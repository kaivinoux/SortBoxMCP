import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from "electron";
import {
  DEFAULT_MICROSOFT_CLIENT_ID,
  detectProviderFromEmail,
  extractCustomMicrosoftClientId,
  resolveMicrosoftClientId,
} from "../shared/providers.js";
import type {
  AddAccountInput,
  AppSettings,
  InboxMessageQueryOptions,
  MailAccount,
  McpActivityEvent,
  SendEmailInput,
  SenderGroup,
  SenderQueryOptions,
  SortMoveItem,
  TestAccountInput,
  UnsubscribeRequest,
  UnsubscribeResult,
  UpdateAccountInput,
  UpdateEmailFlagsInput,
} from "../shared/types.js";
import {
  classifyUnsubscribeHttpResponse,
  sanitizeUnsubscribeHttpUrl,
  sanitizeUnsubscribeMailto,
} from "../shared/unsubscribeUtils.js";
import { runMicrosoftPkceLogin } from "./credentials/microsoftOAuth.js";
import { SecretVault, type EncryptionProvider } from "./credentials/vault.js";
import { checkEmailLeaksWithFetcher } from "../shared/leakCheck.js";
import { AppDatabase } from "./db/database.js";
import { ImapConnector } from "./mail/imapConnector.js";
import { sendAccountEmail } from "./mail/smtpSender.js";
import { McpHttpBridge, startMcpStdioServer } from "./mcp/mcpServer.js";
import { generateSortSpecWithBuiltinAi } from "./triage/aiClient.js";
import { PlanEngine } from "./triage/planEngine.js";
import {
  buildZeroConfigPrompt,
  parseImportedSortPlanJson,
} from "./triage/promptExporter.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isStdioMcpMode = process.argv.includes("--mcp-stdio");

if (isStdioMcpMode) {
  // Never allow stray console logs to corrupt JSON-RPC on stdout in stdio MCP mode
  console.log = (...args: unknown[]) => console.error(...args);
}

const AI_SECRET_KEY = "__sortbox_builtin_ai_key__";

const safeStorageCrypto: EncryptionProvider = {
  isAvailable: () => safeStorage.isEncryptionAvailable(),
  encrypt: (plainText: string) =>
    safeStorage.encryptString(plainText).toString("base64"),
  decrypt: (encoded: string) =>
    safeStorage.decryptString(Buffer.from(encoded, "base64")),
};

let mainWindow: BrowserWindow | null = null;
const mcpActivityLog: McpActivityEvent[] = [];

function migrateLegacyUserData(userDataDir: string): void {
  const newDb = path.join(userDataDir, "sortbox.sqlite");
  if (fs.existsSync(newDb)) return;

  const appDataDir = app.getPath("appData");
  for (const legacyName of [
    "IA For EveryOne — SortBox E-Mail",
    "ia-for-everyone-sortbox-email",
    "SortBox MCP",
    "sortbox-mcp",
  ]) {
    const legacyDir = path.join(appDataDir, legacyName);
    const legacyDb = path.join(legacyDir, "sortbox.sqlite");
    if (!fs.existsSync(legacyDb)) continue;

    fs.mkdirSync(userDataDir, { recursive: true });
    for (const file of [
      "sortbox.sqlite",
      "sortbox.sqlite-wal",
      "sortbox.sqlite-shm",
      "vault.json",
    ]) {
      const src = path.join(legacyDir, file);
      const dst = path.join(userDataDir, file);
      if (fs.existsSync(src) && !fs.existsSync(dst)) {
        fs.copyFileSync(src, dst);
      }
    }
    break;
  }
}

function createServices() {
  const userDataDir = app.getPath("userData");
  migrateLegacyUserData(userDataDir);
  const db = new AppDatabase(path.join(userDataDir, "sortbox.sqlite"));
  const vault = new SecretVault(
    path.join(userDataDir, "vault.json"),
    safeStorageCrypto,
  );
  const connector = new ImapConnector(db, vault);
  const planEngine = new PlanEngine(db, connector);
  return { db, vault, connector, planEngine };
}

function sendToUi(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function pushMcpActivity(ev: McpActivityEvent): void {
  mcpActivityLog.unshift(ev);
  if (mcpActivityLog.length > 50) mcpActivityLog.length = 50;
  sendToUi("mcp:activity", ev);
}

function createWindow(): void {
  const iconPath = path.join(__dirname, "../../build/icon.png");
  mainWindow = new BrowserWindow({
    width: 1260,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    title: "AI For EveryOne — SortBox E-Mail",
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    backgroundColor: "#020617",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.setMenuBarVisibility(false);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    const cleanMailto = sanitizeUnsubscribeMailto(url);
    if (cleanMailto) {
      shell.openExternal(cleanMailto).catch(() => {});
      return { action: "deny" };
    }
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        shell.openExternal(parsed.toString()).catch(() => {});
      }
    } catch {
      // Ignore malformed links
    }
    return { action: "deny" };
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, "../../dist/index.html"));
  }
}

async function boot(): Promise<void> {
  if (!isStdioMcpMode) {
    const gotLock = app.requestSingleInstanceLock();
    if (!gotLock) {
      app.quit();
      return;
    }
    app.on("second-instance", () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
      }
    });
  }

  await app.whenReady();
  const { db, vault, connector, planEngine } = createServices();

  if (isStdioMcpMode) {
    await startMcpStdioServer({ db, connector, planEngine });
    return;
  }

  const mcpHttp = new McpHttpBridge({
    db,
    connector,
    planEngine,
    onActivity: pushMcpActivity,
    onPlanUpdated: (plan) => sendToUi("plans:updated", plan),
  });

  const userDataDir = app.getPath("userData");
  const dbPath = path.join(userDataDir, "sortbox.sqlite");

  function writeRuntimeInfo(mcpEnabled: boolean, port: number) {
    try {
      fs.mkdirSync(userDataDir, { recursive: true });
      fs.writeFileSync(
        path.join(userDataDir, "runtime.json"),
        JSON.stringify({ mcpEnabled, port, dbPath }, null, 2),
        "utf8",
      );
    } catch {
      // Best-effort runtime discovery file
    }
  }

  const initialSettings = db.getSettings();
  if (initialSettings.mcpEnabled) {
    mcpHttp
      .start(initialSettings.mcpPort)
      .then(() => writeRuntimeInfo(true, mcpHttp.getPort() ?? initialSettings.mcpPort))
      .catch((err) => {
        console.error("Failed to start MCP HTTP server:", err);
      });
  } else {
    writeRuntimeInfo(false, initialSettings.mcpPort);
  }

  const withCredentialStatus = (acc: MailAccount): MailAccount => ({
    ...acc,
    hasCredentials: vault.hasSecret(acc.id),
  });

  // --- IPC: Accounts ---
  ipcMain.handle("accounts:list", () =>
    db.listAccounts().map(withCredentialStatus),
  );

  ipcMain.handle("accounts:detectProvider", (_e, email: string) =>
    detectProviderFromEmail(email),
  );

  ipcMain.handle("accounts:test", async (_e, input: TestAccountInput) => {
    if (!input.secret && input.accountId) {
      const saved = db.getAccount(input.accountId);
      if (!saved) throw new Error("Compte introuvable.");
      return connector.testSavedAccount(saved, {
        imapHost: input.imapHost,
        imapPort: input.imapPort,
        imapSecure: input.imapSecure,
        authMode: input.authMode,
      });
    }
    return connector.testConnection(
      {
        email: input.email.trim().toLowerCase(),
        authMode: input.authMode,
        imapHost: input.imapHost.trim(),
        imapPort: input.imapPort,
        imapSecure: input.imapSecure,
      },
      { password: input.secret || "" },
    );
  });

  ipcMain.handle("accounts:add", async (_e, input: AddAccountInput) => {
    const existing = db.getAccountByEmail(input.email);
    if (existing) {
      const updated = db.updateAccount({
        id: existing.id,
        label: input.label,
        provider: input.provider,
        authMode: input.authMode,
        imapHost: input.imapHost,
        imapPort: input.imapPort,
        imapSecure: input.imapSecure,
      });
      if (input.secret) {
        vault.setSecret(existing.id, { password: input.secret });
      }
      return withCredentialStatus(updated);
    }

    const id = crypto.randomUUID();
    const account = db.createAccount(id, input);
    try {
      if (input.secret) {
        vault.setSecret(id, { password: input.secret });
      }
      return withCredentialStatus(account);
    } catch (err) {
      db.deleteAccount(id);
      throw err;
    }
  });

  ipcMain.handle("accounts:update", (_e, input: UpdateAccountInput) => {
    const updated = db.updateAccount(input);
    if (input.clearSecret) {
      vault.deleteSecret(updated.id);
    } else if (input.secret && input.secret.trim()) {
      vault.setSecret(updated.id, { password: input.secret });
    }
    return withCredentialStatus(updated);
  });

  ipcMain.handle("accounts:disconnect", (_e, accountId: string) => {
    const acc = db.getAccount(accountId);
    if (!acc) throw new Error("Compte introuvable.");
    vault.deleteSecret(accountId);
    db.updateAccountSyncStatus(accountId, "idle", null);
    const refreshed = db.getAccount(accountId) || acc;
    return withCredentialStatus(refreshed);
  });

  ipcMain.handle(
    "accounts:microsoftLogin",
    async (
      _e,
      clientId: string,
      loginHint?: string,
      targetAccountId?: string,
    ) => {
      const currentSettings = db.getSettings();
      const effectiveClientId = resolveMicrosoftClientId(
        clientId,
        extractCustomMicrosoftClientId(currentSettings.microsoftClientId),
      );
      const targetAcc = targetAccountId
        ? db.getAccount(targetAccountId)
        : undefined;
      const hint = loginHint || targetAcc?.email;
      const tokens = await runMicrosoftPkceLogin({
        clientId: effectiveClientId,
        loginHint: hint,
        openExternal: (url) => shell.openExternal(url),
      });
      const email = (tokens.email || hint || "").trim().toLowerCase();
      if (!email) {
        throw new Error("Impossible de déterminer l'adresse email Microsoft.");
      }
      const persistedCustom =
        effectiveClientId === DEFAULT_MICROSOFT_CLIENT_ID ? "" : effectiveClientId;
      if (persistedCustom !== currentSettings.microsoftClientId) {
        db.saveSettings({ microsoftClientId: persistedCustom });
      }
      const existing = targetAcc || db.getAccountByEmail(email);
      const account = existing
        ? db.updateAccount({
            id: existing.id,
            provider: "microsoft",
            authMode: "microsoft_oauth",
            imapHost: "outlook.office365.com",
            imapPort: 993,
            imapSecure: true,
          })
        : db.createAccount(crypto.randomUUID(), {
            email,
            label: email,
            provider: "microsoft",
            authMode: "microsoft_oauth",
            imapHost: "outlook.office365.com",
            imapPort: 993,
            imapSecure: true,
          });
      vault.setSecret(account.id, {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresAt: tokens.expiresAt,
        hasSmtpScope: tokens.hasSmtpScope ?? true,
      });
      return withCredentialStatus(account);
    },
  );

  ipcMain.handle("accounts:delete", (_e, accountId: string) => {
    vault.deleteSecret(accountId);
    db.deleteAccount(accountId);
  });

  ipcMain.handle(
    "accounts:sync",
    async (_e, accountId: string, folderPath?: string, limit?: number) => {
      const account = db.getAccount(accountId);
      if (!account) throw new Error("Compte introuvable.");
      return connector.syncAccount(account, {
        folderPath: folderPath || "INBOX",
        limit,
        onProgress: (ev) => sendToUi("sync:progress", ev),
      });
    },
  );

  // --- IPC: Folders & Emails ---
  ipcMain.handle("folders:list", (_e, accountId?: string) =>
    db.listFolders(accountId),
  );

  ipcMain.handle("emails:stats", (_e, accountId?: string, folderPath?: string) =>
    db.getAuditStats(accountId, folderPath),
  );

  ipcMain.handle("emails:senderGroups", (_e, opts: SenderQueryOptions) =>
    db.querySenderGroups(opts),
  );

  ipcMain.handle("emails:search", (_e, query: string, accountId?: string) =>
    db.searchEmailsFts(query, accountId, 100),
  );

  ipcMain.handle("emails:list", (_e, opts: InboxMessageQueryOptions) =>
    db.listInboxMessages(opts),
  );

  ipcMain.handle(
    "emails:getBody",
    async (
      _e,
      params: { accountId: string; folderPath: string; uid: number; markSeen?: boolean },
    ) => {
      const account = db.getAccount(params.accountId);
      if (!account) throw new Error("Compte introuvable.");
      return connector.fetchMessageDetail({
        account,
        folderPath: params.folderPath,
        uid: params.uid,
        markSeen: params.markSeen,
      });
    },
  );

  ipcMain.handle(
    "emails:setFlags",
    async (_e, params: UpdateEmailFlagsInput) => {
      const account = db.getAccount(params.accountId);
      if (!account) throw new Error("Compte introuvable.");
      await connector.setMessageFlags({
        account,
        folderPath: params.folderPath,
        uid: params.uid,
        seen: params.seen,
        flagged: params.flagged,
      });
    },
  );

  ipcMain.handle(
    "emails:moveSingle",
    async (
      _e,
      params: { accountId: string; sourceFolder: string; uid: number; destFolder: string },
    ) => {
      const account = db.getAccount(params.accountId);
      if (!account) throw new Error("Compte introuvable.");
      const res = await connector.moveUidsInWaves({
        account,
        sourceFolder: params.sourceFolder,
        destFolder: params.destFolder,
        uids: [params.uid],
      });
      if (res.movedCount > 0) {
        db.removeMovedEmails(params.accountId, params.sourceFolder, [params.uid]);
      }
      return res;
    },
  );

  ipcMain.handle(
    "emails:deleteForever",
    async (
      _e,
      params: { accountId: string; folderPath: string; uid: number },
    ) => {
      const account = db.getAccount(params.accountId);
      if (!account) throw new Error("Compte introuvable.");
      await connector.deleteMessagePermanently({
        account,
        folderPath: params.folderPath,
        uid: params.uid,
      });
    },
  );

  ipcMain.handle(
    "emails:saveAttachment",
    async (
      _e,
      params: { accountId: string; folderPath: string; uid: number; attachmentId: string },
    ) => {
      const account = db.getAccount(params.accountId);
      if (!account) throw new Error("Compte introuvable.");
      const att = await connector.getAttachmentContent({
        account,
        folderPath: params.folderPath,
        uid: params.uid,
        attachmentId: params.attachmentId,
      });
      const safeFilename = path.basename(att.filename || "piece-jointe").replace(/[<>:"/\\|?*]/g, "_");
      const saveOpts = {
        defaultPath: path.join(app.getPath("downloads"), safeFilename),
      };
      const picked = mainWindow
        ? await dialog.showSaveDialog(mainWindow, saveOpts)
        : await dialog.showSaveDialog(saveOpts);
      if (picked.canceled || !picked.filePath) {
        return { saved: false, filePath: null };
      }
      fs.writeFileSync(picked.filePath, att.content);
      return { saved: true, filePath: picked.filePath };
    },
  );

  ipcMain.handle("emails:send", async (_e, input: SendEmailInput) => {
    const account = db.getAccount(input.accountId);
    if (!account) throw new Error("Compte introuvable.");
    return sendAccountEmail({ account, connector, input });
  });

  ipcMain.handle(
    "emails:markUnsubscribed",
    (
      _e,
      params: {
        accountId: string;
        senderKey: string;
        status?: "confirmed" | "pending" | "failed";
        method?: string;
        targetUrl?: string | null;
        detail?: string | null;
      },
    ) =>
      db.saveUnsubscribeStatus({
        accountId: params.accountId,
        senderKey: params.senderKey,
        status: params.status || "confirmed",
        method: params.method || "manual",
        targetUrl: params.targetUrl ?? null,
        detail: params.detail ?? null,
      }),
  );

  ipcMain.handle(
    "emails:unsubscribe",
    async (
      _e,
      req: UnsubscribeRequest,
      opts?: { openBrowserIfNeeded?: boolean },
    ): Promise<UnsubscribeResult> => {
      const openBrowserIfNeeded = opts?.openBrowserIfNeeded !== false;
      const matchValue =
        req.matchBy === "domain"
          ? (req.domain || req.groupKey).trim().toLowerCase()
          : (req.fromAddr || req.groupKey).trim().toLowerCase();

      const cachedList = db.getCandidateEmailsForGroup({
        accountId: req.accountId,
        folderPath: req.folderPath,
        matchType: req.matchBy,
        matchValue,
        limit: 6,
      });

      interface CandidateSource {
        uid: number;
        httpUrl: string | null;
        mailtoUrl: string | null;
        oneClick: boolean;
        fromBody: boolean;
        dateIso: string;
      }

      const candidates: CandidateSource[] = [];
      const seenLinks = new Set<string>();
      const pushCandidate = (c: CandidateSource) => {
        const cleanHttp = c.httpUrl ? sanitizeUnsubscribeHttpUrl(c.httpUrl) : null;
        const cleanMailto = c.mailtoUrl ? sanitizeUnsubscribeMailto(c.mailtoUrl) : null;
        if (!cleanHttp && !cleanMailto) return;
        const dedupKey = `${cleanHttp || ""}::${cleanMailto || ""}::${c.oneClick ? 1 : 0}`;
        if (seenLinks.has(dedupKey)) return;
        seenLinks.add(dedupKey);
        candidates.push({
          ...c,
          httpUrl: cleanHttp,
          mailtoUrl: cleanMailto,
        });
      };

      const account = db.getAccount(req.accountId);
      let newestDateIso = req.latestDateIso || cachedList[0]?.dateIso || "";

      if (account) {
        try {
          const liveCandidates = await connector.findLatestUnsubscribeCandidates({
            account,
            folderPath: req.folderPath,
            matchValue,
            cachedUids: cachedList.map((c) => c.uid),
            limit: 5,
          });
          for (const lc of liveCandidates) {
            if (!newestDateIso && lc.dateIso) newestDateIso = lc.dateIso;
            if (lc.uid > 0 && cachedList.some((c) => c.uid === lc.uid)) {
              db.updateEmailUnsubscribeInfo({
                accountId: req.accountId,
                folderPath: req.folderPath,
                uid: lc.uid,
                hasUnsubscribe: lc.hasUnsubscribe,
                unsubscribeUrl: lc.unsubscribeUrl,
                unsubscribeMailto: lc.unsubscribeMailto,
                unsubscribeOneClick: lc.unsubscribeOneClick,
              });
            }
            pushCandidate({
              uid: lc.uid,
              httpUrl: lc.unsubscribeUrl,
              mailtoUrl: lc.unsubscribeMailto,
              oneClick: lc.unsubscribeOneClick,
              fromBody: lc.fromBody,
              dateIso: lc.dateIso,
            });
          }
        } catch {
          // Offline or temporary IMAP error: fall back cleanly to cached DB links
        }
      }

      for (const c of cachedList) {
        if (!newestDateIso && c.dateIso) newestDateIso = c.dateIso;
        pushCandidate({
          uid: c.uid,
          httpUrl: c.unsubscribeUrl,
          mailtoUrl: c.unsubscribeMailto,
          oneClick: c.unsubscribeOneClick,
          fromBody: false,
          dateIso: c.dateIso,
        });
      }

      if (req.unsubscribeUrl || req.unsubscribeMailto) {
        pushCandidate({
          uid: 0,
          httpUrl: req.unsubscribeUrl ?? null,
          mailtoUrl: req.unsubscribeMailto ?? null,
          oneClick: Boolean(req.unsubscribeOneClick),
          fromBody: false,
          dateIso: newestDateIso,
        });
      }

      const probeHttp = async (
        url: string,
        method: "GET" | "POST",
      ): Promise<{ ok: true; status: number; body: string; finalUrl: string } | { ok: false; reason: string }> => {
        try {
          const headers: Record<string, string> = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) SortBoxEmail/0.2",
            Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8",
          };
          const init: RequestInit = {
            method,
            headers,
            redirect: "follow",
            signal: AbortSignal.timeout(10000),
          };
          if (method === "POST") {
            headers["Content-Type"] = "application/x-www-form-urlencoded";
            init.body = "List-Unsubscribe=One-Click";
          }
          const resp = await fetch(url, init);
          const text = (await resp.text().catch(() => "")).slice(0, 128 * 1024);
          return {
            ok: true,
            status: resp.status,
            body: text,
            finalUrl: resp.url || url,
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return {
            ok: false,
            reason: /ENOTFOUND|EAI_AGAIN|fetch failed/i.test(msg)
              ? "Domaine injoignable ou expiré"
              : msg,
          };
        }
      };

      let lastFailureReason: string | null = null;
      let lastFailedUrl: string | null = null;
      let firstMailtoFallback: string | null = null;

      for (const cand of candidates) {
        if (!firstMailtoFallback && cand.mailtoUrl) {
          firstMailtoFallback = cand.mailtoUrl;
        }
        if (!cand.httpUrl) continue;

        if (cand.oneClick) {
          const postRes = await probeHttp(cand.httpUrl, "POST");
          if (postRes.ok && postRes.status >= 200 && postRes.status < 300) {
            const report = classifyUnsubscribeHttpResponse(postRes.status, postRes.body);
            if (report.outcome === "expired") {
              lastFailureReason = report.reason;
              lastFailedUrl = cand.httpUrl;
              continue;
            }
            const statusKey =
              report.outcome === "already_unsubscribed"
                ? "already_unsubscribed"
                : "one_click_sent";
            const msg =
              statusKey === "already_unsubscribed"
                ? report.reason
                : `Désinscription automatique 1-clic vérifiée (HTTP ${postRes.status}).`;
            const at = db.saveUnsubscribeStatus({
              accountId: req.accountId,
              senderKey: matchValue,
              status: "confirmed",
              method: "one_click_post",
              targetUrl: cand.httpUrl,
              detail: msg,
            });
            return {
              status: statusKey,
              verified: true,
              method: "one_click_post",
              url: postRes.finalUrl || cand.httpUrl,
              message: msg,
              unsubscribedAt: at,
            };
          }
        }

        const getRes = await probeHttp(cand.httpUrl, "GET");
        if (!getRes.ok) {
          lastFailureReason = getRes.reason;
          lastFailedUrl = cand.httpUrl;
          continue;
        }

        const report = classifyUnsubscribeHttpResponse(getRes.status, getRes.body);
        const linkMethod = cand.fromBody ? "body_link" : "https";

        if (report.outcome === "already_unsubscribed") {
          const at = db.saveUnsubscribeStatus({
            accountId: req.accountId,
            senderKey: matchValue,
            status: "confirmed",
            method: linkMethod,
            targetUrl: getRes.finalUrl,
            detail: report.reason,
          });
          return {
            status: "already_unsubscribed",
            verified: true,
            method: linkMethod,
            url: getRes.finalUrl,
            message: report.reason,
            unsubscribedAt: at,
          };
        }

        if (report.outcome === "confirmed") {
          const at = db.saveUnsubscribeStatus({
            accountId: req.accountId,
            senderKey: matchValue,
            status: "confirmed",
            method: linkMethod,
            targetUrl: getRes.finalUrl,
            detail: report.reason,
          });
          return {
            status: "confirmed_get",
            verified: true,
            method: linkMethod,
            url: getRes.finalUrl,
            message: report.reason,
            unsubscribedAt: at,
          };
        }

        if (report.outcome === "needs_manual") {
          db.saveUnsubscribeStatus({
            accountId: req.accountId,
            senderKey: matchValue,
            status: "pending",
            method: linkMethod,
            targetUrl: getRes.finalUrl,
            detail: report.reason,
          });
          if (openBrowserIfNeeded) {
            await shell.openExternal(getRes.finalUrl);
          }
          return {
            status: "opened_browser",
            verified: false,
            method: linkMethod,
            url: getRes.finalUrl,
            message: openBrowserIfNeeded
              ? "Page active vérifiée et ouverte : valide sur le site puis clique « C'est fait »."
              : "Page active vérifiée — ouvre le lien pour confirmer.",
            unsubscribedAt: null,
          };
        }

        lastFailureReason = report.reason;
        lastFailedUrl = cand.httpUrl;
      }

      if (firstMailtoFallback) {
        db.saveUnsubscribeStatus({
          accountId: req.accountId,
          senderKey: matchValue,
          status: "pending",
          method: "mailto",
          targetUrl: firstMailtoFallback,
          detail: "E-mail préparé — confirmation après envoi.",
        });
        if (openBrowserIfNeeded) {
          await shell.openExternal(firstMailtoFallback);
        }
        return {
          status: "opened_mailto",
          verified: false,
          method: "mailto",
          url: firstMailtoFallback,
          message: openBrowserIfNeeded
            ? "E-mail préparé : envoie-le puis clique sur « C'est fait »."
            : "Envoi d'e-mail de désinscription requis.",
          unsubscribedAt: null,
        };
      }

      if (lastFailureReason) {
        const ageDays =
          newestDateIso && !Number.isNaN(new Date(newestDateIso).getTime())
            ? Math.max(0, Math.round((Date.now() - new Date(newestDateIso).getTime()) / 86_400_000))
            : null;
        const ageHint =
          ageDays !== null && ageDays >= 60
            ? ` (dernier mail reçu il y a ${ageDays} jours : tu es probablement déjà désinscrit ou la campagne est terminée)`
            : "";
        const fullMsg = `Aucun lien valide trouvé : ${lastFailureReason}${ageHint}.`;
        db.saveUnsubscribeStatus({
          accountId: req.accountId,
          senderKey: matchValue,
          status: "failed",
          method: "https",
          targetUrl: lastFailedUrl,
          detail: fullMsg,
        });
        return {
          status: "expired",
          verified: false,
          method: "https",
          url: lastFailedUrl,
          message: fullMsg,
          unsubscribedAt: null,
        };
      }

      return {
        status: "not_found",
        verified: false,
        method: "none",
        url: null,
        message: "Aucun lien de désinscription détecté sur les derniers messages.",
        unsubscribedAt: null,
      };
    },
  );

  // --- IPC: Plans ---
  ipcMain.handle("plans:list", () => db.listPlans());

  ipcMain.handle(
    "plans:createFromSenders",
    (
      _e,
      params: {
        title?: string;
        selections: Array<{
          group: SenderGroup;
          destFolder: string;
          matchBy?: "sender" | "domain";
        }>;
      },
    ) => planEngine.createPlanFromSenderGroups(params),
  );

  ipcMain.handle("plans:createFromRules", (_e, accountId?: string) =>
    planEngine.createPlanFromRules(accountId),
  );

  ipcMain.handle(
    "plans:importJson",
    (_e, accountId: string, rawJson: string) => {
      const spec = parseImportedSortPlanJson(rawJson);
      return planEngine.createPlanFromImportedSpec({
        spec,
        accountId,
        source: "ai_import",
      });
    },
  );

  ipcMain.handle(
    "plans:toggleMove",
    (_e, planId: string, moveId: string, checked: boolean) => {
      const plan = db.getPlan(planId);
      if (!plan) return null;
      plan.moves = plan.moves.map((m) =>
        m.id === moveId ? { ...m, checked } : m,
      );
      db.savePlan(plan);
      return plan;
    },
  );

  ipcMain.handle("plans:removeMove", (_e, planId: string, moveId: string) => {
    const plan = db.getPlan(planId);
    if (!plan) return null;
    plan.moves = plan.moves.filter((m) => m.id !== moveId);
    db.savePlan(plan);
    return plan;
  });

  ipcMain.handle("plans:delete", (_e, planId: string) => {
    db.deletePlan(planId);
  });

  ipcMain.handle("plans:apply", async (_e, planId: string) => {
    return planEngine.applyPlan(planId, (ev) => sendToUi("plan:progress", ev));
  });

  // --- IPC: Rules & History ---
  ipcMain.handle("rules:list", () => db.listRules());
  ipcMain.handle("rules:saveMovesAsRules", (_e, moves: SortMoveItem[]) =>
    planEngine.saveMovesAsRules(moves),
  );
  ipcMain.handle("rules:toggle", (_e, ruleId: string, enabled: boolean) => {
    const rule = db.listRules().find((r) => r.id === ruleId);
    if (rule) {
      db.saveRule({ ...rule, enabled });
    }
    return db.listRules();
  });
  ipcMain.handle("rules:delete", (_e, ruleId: string) => {
    db.deleteRule(ruleId);
    return db.listRules();
  });

  ipcMain.handle("history:list", () => db.listHistory(50));
  ipcMain.handle("history:undo", (_e, historyId: string) =>
    planEngine.undoHistoryEntry(historyId),
  );

  // --- IPC: AI & Zero-config Export ---
  ipcMain.handle(
    "ai:buildPrompt",
    (
      _e,
      opts: { accountId?: string; folderPath?: string; onlyUnknown?: boolean },
    ) => {
      const groups = db.querySenderGroups({
        accountId: opts.accountId,
        folderPath: opts.folderPath,
        limit: 150,
      });
      const folders = db
        .listFolders(opts.accountId === "all" ? undefined : opts.accountId)
        .map((f) => f.name);
      return buildZeroConfigPrompt(groups, folders, {
        onlyUnknown: opts.onlyUnknown ?? true,
      });
    },
  );

  ipcMain.handle(
    "ai:runBuiltin",
    async (_e, accountId: string, folderPath?: string) => {
      const settings = db.getSettings();
      const apiSecret = vault.getSecret(AI_SECRET_KEY);
      const groups = db.querySenderGroups({
        accountId,
        folderPath,
        limit: 120,
      });
      const folders = db.listFolders(accountId).map((f) => f.name);
      const spec = await generateSortSpecWithBuiltinAi({
        settings,
        apiKey: apiSecret?.aiApiKey,
        senderGroups: groups,
        existingFolders: folders,
      });
      return planEngine.createPlanFromImportedSpec({
        spec,
        accountId,
        source: "ai_builtin",
      });
    },
  );

  ipcMain.handle("ai:hasApiKey", () => vault.hasSecret(AI_SECRET_KEY));
  ipcMain.handle("ai:saveApiKey", (_e, apiKey: string) => {
    if (!apiKey.trim()) {
      vault.deleteSecret(AI_SECRET_KEY);
      return false;
    }
    vault.setSecret(AI_SECRET_KEY, { aiApiKey: apiKey.trim() });
    return true;
  });

  // --- IPC: Settings & MCP ---
  ipcMain.handle("settings:get", () => db.getSettings());
  ipcMain.handle("settings:save", async (_e, partial: Partial<AppSettings>) => {
    const updated = db.saveSettings(partial);
    if (updated.mcpEnabled) {
      await mcpHttp.start(updated.mcpPort);
      writeRuntimeInfo(true, mcpHttp.getPort() ?? updated.mcpPort);
    } else {
      await mcpHttp.stop();
      writeRuntimeInfo(false, updated.mcpPort);
    }
    return updated;
  });

  ipcMain.handle("mcp:status", () => ({
    running: mcpHttp.isRunning(),
    port: mcpHttp.getPort(),
    url: mcpHttp.isRunning()
      ? `http://127.0.0.1:${mcpHttp.getPort()}/mcp`
      : null,
  }));

  ipcMain.handle("mcp:activity", () => [...mcpActivityLog]);

  ipcMain.handle("mcp:getStdioCommand", () => ({
    executable: process.execPath,
    args: [path.join(__dirname, "mcp", "stdioBridge.js")],
    env: { ELECTRON_RUN_AS_NODE: "1" },
  }));

  ipcMain.handle("app:openExternal", async (_e, url: string) => {
    const cleanMailto = sanitizeUnsubscribeMailto(url);
    if (cleanMailto) {
      await shell.openExternal(cleanMailto);
      return;
    }
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error("Protocole URL non autorisé.");
    }
    await shell.openExternal(parsed.toString());
  });

  ipcMain.handle("security:checkEmailLeaks", async (_e, email: string) =>
    checkEmailLeaksWithFetcher(email, async (url) => {
      const resp = await fetch(url, {
        method: "GET",
        headers: {
          Accept: "application/json",
          "User-Agent": "SortBoxEmail/0.1",
        },
        signal: AbortSignal.timeout(12_000),
      });
      const body = (await resp.text()).slice(0, 512 * 1024);
      return {
        status: resp.status,
        body,
        retryAfter: resp.headers.get("retry-after"),
      };
    }),
  );

  createWindow();

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      mcpHttp.stop().finally(() => {
        db.close();
        app.quit();
      });
    }
  });
}

boot().catch((err) => {
  console.error("SortBox fatal boot error:", err);
  app.exit(1);
});
