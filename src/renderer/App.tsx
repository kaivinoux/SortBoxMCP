import { Capacitor } from "@capacitor/core";
import React, { useCallback, useEffect, useState } from "react";
import { Cpu, Languages, Layers, ListFilter, Mail, MailPlus, Settings2, ShieldAlert, Sparkles } from "lucide-react";
import {
  SUPPORTED_LANGUAGES,
  type AppLanguage,
} from "../shared/i18n.js";
import type {
  AppSettings,
  AuditStats,
  EmailLeakCheckResult,
  EmailMessageDetail,
  ExecutionHistoryEntry,
  FolderInfo,
  MailAccount,
  McpActivityEvent,
  PlanApplyProgressEvent,
  SendEmailInput,
  SenderGroup,
  SenderQueryOptions,
  SortPlan,
  SortRule,
  SyncProgressEvent,
} from "../shared/types.js";
import { AddAccountModal } from "./components/AddAccountModal.js";
import { AiExportView } from "./components/AiExportView.js";
import { ComposeEmailModal, type ComposeMode } from "./components/ComposeEmailModal.js";
import { InboxView } from "./components/InboxView.js";
import { LeakCheckView } from "./components/LeakCheckView.js";
import { ManageAccountsModal } from "./components/ManageAccountsModal.js";
import { McpSettingsView } from "./components/McpSettingsView.js";
import { PlanView } from "./components/PlanView.js";
import { TriageView } from "./components/TriageView.js";
import { useI18n } from "./i18n/I18nContext.js";

type TabId = "inbox" | "triage" | "plan" | "ai" | "leaks" | "mcp";

const INITIAL_SETTINGS: AppSettings = {
  mcpEnabled: false,
  mcpPort: 3847,
  mcpRequireUiConfirmation: true,
  waveBatchSize: 100,
  waveDelayMs: 250,
  aiProvider: "none",
  aiEndpoint: "http://127.0.0.1:11434",
  aiModel: "qwen2.5:7b",
  microsoftClientId: "",
};

export default function App() {
  const { lang, locale, t, setLang } = useI18n();
  const [tab, setTab] = useState<TabId>("inbox");
  const [accounts, setAccounts] = useState<MailAccount[]>([]);
  const [activeAccountId, setActiveAccountId] = useState<string>("all");
  const [folders, setFolders] = useState<FolderInfo[]>([]);
  const [stats, setStats] = useState<AuditStats>({
    totalMessages: 0,
    unreadMessages: 0,
    newsletterMessages: 0,
    totalSizeBytes: 0,
    uniqueSenders: 0,
  });
  const [queryOpts, setQueryOpts] = useState<SenderQueryOptions>({
    accountId: "all",
    folderPath: "INBOX",
    filter: "all",
    groupBy: "sender",
    limit: 250,
  });
  const [senderGroups, setSenderGroups] = useState<SenderGroup[]>([]);
  const [plans, setPlans] = useState<SortPlan[]>([]);
  const [rules, setRules] = useState<SortRule[]>([]);
  const [history, setHistory] = useState<ExecutionHistoryEntry[]>([]);
  const [settings, setSettings] = useState<AppSettings>(INITIAL_SETTINGS);
  const [mcpStatus, setMcpStatus] = useState<{
    running: boolean;
    port: number | null;
    url: string | null;
  }>({ running: false, port: null, url: null });
  const [mcpActivity, setMcpActivity] = useState<McpActivityEvent[]>([]);
  const [syncProgress, setSyncProgress] = useState<SyncProgressEvent | null>(null);
  const [planProgress, setPlanProgress] = useState<PlanApplyProgressEvent | null>(null);
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [manageAccountsOpen, setManageAccountsOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<MailAccount | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);
  const [leakResults, setLeakResults] = useState<Record<string, EmailLeakCheckResult>>({});
  const [inboxRefreshNonce, setInboxRefreshNonce] = useState(0);
  const [composeState, setComposeState] = useState<{
    open: boolean;
    mode: ComposeMode;
    replyTarget: EmailMessageDetail | null;
  }>({ open: false, mode: "new", replyTarget: null });

  const refreshData = useCallback(
    async (optsOverride?: SenderQueryOptions) => {
      const effectiveOpts = optsOverride ?? {
        ...queryOpts,
        accountId: activeAccountId,
      };
      const [accs, flds, st, grps, pls, rls, hist, cfg, mcpSt, mcpLog] =
        await Promise.all([
          window.sortbox.accounts.list(),
          window.sortbox.folders.list(
            activeAccountId === "all" ? undefined : activeAccountId,
          ),
          window.sortbox.emails.stats(
            activeAccountId === "all" ? undefined : activeAccountId,
            effectiveOpts.folderPath,
          ),
          window.sortbox.emails.senderGroups(effectiveOpts),
          window.sortbox.plans.list(),
          window.sortbox.rules.list(),
          window.sortbox.history.list(),
          window.sortbox.settings.get(),
          window.sortbox.mcp.status(),
          window.sortbox.mcp.activity(),
        ]);

      setAccounts(accs);
      setFolders(flds);
      setStats(st);
      setSenderGroups(grps);
      setPlans(pls);
      setRules(rls);
      setHistory(hist);
      setSettings(cfg);
      setMcpStatus(mcpSt);
      setMcpActivity(mcpLog);
      setInboxRefreshNonce((n) => n + 1);
    },
    [activeAccountId, queryOpts],
  );

  useEffect(() => {
    refreshData().catch((err) =>
      setBannerError(err instanceof Error ? err.message : String(err)),
    );
  }, [refreshData]);

  useEffect(() => {
    const unsubSync = window.sortbox.events.onSyncProgress((ev) => {
      setSyncProgress(ev);
      if (ev.status === "done" || ev.status === "error") {
        refreshData().catch(() => {});
      }
    });
    const unsubPlan = window.sortbox.events.onPlanProgress((ev) => {
      setPlanProgress(ev);
    });
    const unsubMcp = window.sortbox.events.onMcpActivity((ev) => {
      setMcpActivity((prev) => [ev, ...prev].slice(0, 50));
    });
    const unsubPlanUpdated = window.sortbox.events.onPlanUpdated(() => {
      window.sortbox.plans.list().then(setPlans).catch(() => {});
    });
    async function handleSendEmail(input: SendEmailInput) {
    const res = await window.sortbox.emails.send(input);
    setBannerError(null);
    setBannerSuccess(
      res.appendedToSent ? t.inbox.sentSavedNotice : t.inbox.sentSuccess,
    );
    await refreshData();
  }

  return () => {
      unsubSync();
      unsubPlan();
      unsubMcp();
      unsubPlanUpdated();
    };
  }, [refreshData]);

  const isMobileNative = Capacitor.isNativePlatform();
  const pendingMoveCount = plans.reduce(
    (sum, p) => sum + p.moves.filter((m) => m.checked).length,
    0,
  );

  function openEditAccount(acc: MailAccount) {
    setEditingAccount(acc);
    setAddModalOpen(true);
  }

  async function handleDisconnectAccount(accountId: string) {
    await window.sortbox.accounts.disconnect(accountId);
    await refreshData();
  }

  async function handleDeleteAccount(accountId: string) {
    await window.sortbox.accounts.delete(accountId);
    if (activeAccountId === accountId) {
      setActiveAccountId("all");
      setQueryOpts((prev) => ({ ...prev, accountId: "all" }));
      await refreshData({ ...queryOpts, accountId: "all" });
    } else {
      await refreshData();
    }
  }

  async function handleTestSavedAccount(acc: MailAccount) {
    return window.sortbox.accounts.test({
      accountId: acc.id,
      email: acc.email,
      provider: acc.provider,
      authMode: acc.authMode,
      imapHost: acc.imapHost,
      imapPort: acc.imapPort,
      imapSecure: acc.imapSecure,
    });
  }

  async function handleSendEmail(input: SendEmailInput) {
    const res = await window.sortbox.emails.send(input);
    setBannerError(null);
    setBannerSuccess(
      res.appendedToSent ? t.inbox.sentSavedNotice : t.inbox.sentSuccess,
    );
    await refreshData();
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-3 sm:p-4 lg:p-6 pb-24 lg:pb-6">
      <div className="max-w-7xl mx-auto space-y-4">
        {/* Top Header */}
        <header className="bg-slate-900 border border-slate-800 rounded-2xl px-5 py-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <img
              src="./icon.png"
              alt="AI For EveryOne — SortBox E-Mail"
              className="w-11 h-11 rounded-xl shadow-md object-cover shrink-0"
            />
            <div>
              <h1 className="text-base font-semibold tracking-tight">
                AI For EveryOne — SortBox E-Mail
              </h1>
              <p className="text-xs text-slate-400">
                {t.header.subtitle}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="inline-flex items-center gap-1.5 text-xs bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2">
              <Languages className="w-3.5 h-3.5 text-sky-400 shrink-0" />
              <select
                aria-label={t.header.languageAria}
                value={lang}
                onChange={(e) => setLang(e.target.value as AppLanguage)}
                className="bg-slate-950 text-slate-200 outline-none cursor-pointer"
              >
                {SUPPORTED_LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label}
                  </option>
                ))}
              </select>
            </div>

            <select
              value={activeAccountId}
              onChange={(e) => {
                const nextAcc = e.target.value;
                setActiveAccountId(nextAcc);
                setQueryOpts((prev) => ({ ...prev, accountId: nextAcc }));
              }}
              className="text-xs bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 outline-none"
            >
              <option value="all">
                {t.header.allMailboxes} ({accounts.length})
              </option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label} ({a.email})
                  {a.hasCredentials === false ? ` ${t.header.disconnectedTag}` : ""}
                </option>
              ))}
            </select>

            {accounts.length > 0 && (
              <button
                type="button"
                onClick={() => setManageAccountsOpen(true)}
                className="text-xs px-3 py-2 rounded-lg border border-slate-700 bg-slate-950 hover:bg-slate-800 text-slate-200 font-medium flex items-center gap-1.5 cursor-pointer"
              >
                <Settings2 className="w-3.5 h-3.5 text-sky-400" />
                {t.header.manageBtn} ({accounts.length})
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setEditingAccount(null);
                setAddModalOpen(true);
              }}
              className="text-xs px-3.5 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <MailPlus className="w-3.5 h-3.5" />
              {t.header.addMailboxBtn}
            </button>
          </div>
        </header>

        {bannerError && (
          <div className="p-3 rounded-xl bg-rose-950/60 border border-rose-700 text-rose-200 text-xs flex justify-between items-center">
            <span>{bannerError}</span>
            <button
              type="button"
              onClick={() => setBannerError(null)}
              className="underline cursor-pointer"
            >
              {t.header.close}
            </button>
          </div>
        )}

        {bannerSuccess && (
          <div className="p-3 rounded-xl bg-emerald-950/60 border border-emerald-700 text-emerald-200 text-xs flex justify-between items-center">
            <span>{bannerSuccess}</span>
            <button
              type="button"
              onClick={() => setBannerSuccess(null)}
              className="underline cursor-pointer"
            >
              {t.header.close}
            </button>
          </div>
        )}

        {/* Onboarding Banner if 0 accounts */}
        {accounts.length === 0 && (
          <div className="bg-slate-900 border border-sky-800/70 rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-sky-300">
                {t.onboarding.title}
              </h2>
              <p className="text-xs text-slate-300 max-w-2xl">
                {t.onboarding.body}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setAddModalOpen(true)}
              className="text-xs px-4 py-2.5 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold cursor-pointer"
            >
              {t.onboarding.cta}
            </button>
          </div>
        )}

        {/* Main Body */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Sidebar (Desktop) */}
          <aside className="lg:col-span-3 space-y-4">
            <nav className="hidden lg:block bg-slate-900 border border-slate-800 rounded-2xl p-2 space-y-1 text-xs font-medium">
              <button
                type="button"
                onClick={() => setTab("inbox")}
                className={`w-full px-3 py-2.5 rounded-xl flex items-center justify-between cursor-pointer ${
                  tab === "inbox"
                    ? "bg-sky-500 text-slate-950 font-semibold"
                    : "text-slate-300 hover:bg-slate-800"
                }`}
              >
                <span className="flex items-center gap-2">
                  <Mail className="w-4 h-4" />
                  {t.tabs.inbox}
                </span>
                {stats.unreadMessages > 0 ? (
                  <span className="px-1.5 py-0.5 rounded-md bg-amber-400 text-slate-950 font-bold tabular-nums">
                    {stats.unreadMessages}
                  </span>
                ) : (
                  <span className="opacity-75">{t.tabs.inboxBadge}</span>
                )}
              </button>

              <button
                type="button"
                onClick={() => setTab("triage")}
                className={`w-full px-3 py-2.5 rounded-xl flex items-center justify-between cursor-pointer ${
                  tab === "triage"
                    ? "bg-sky-500 text-slate-950 font-semibold"
                    : "text-slate-300 hover:bg-slate-800"
                }`}
              >
                <span className="flex items-center gap-2">
                  <ListFilter className="w-4 h-4" />
                  {t.tabs.triage}
                </span>
                <span className="opacity-75">{t.tabs.triageBadge}</span>
              </button>

              <button
                type="button"
                onClick={() => setTab("plan")}
                className={`w-full px-3 py-2.5 rounded-xl flex items-center justify-between cursor-pointer ${
                  tab === "plan"
                    ? "bg-sky-500 text-slate-950 font-semibold"
                    : "text-slate-300 hover:bg-slate-800"
                }`}
              >
                <span className="flex items-center gap-2">
                  <Layers className="w-4 h-4" />
                  {t.tabs.plan}
                </span>
                {pendingMoveCount > 0 && (
                  <span className="px-1.5 py-0.5 rounded-md bg-emerald-500 text-slate-950 font-bold tabular-nums">
                    {pendingMoveCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => setTab("ai")}
                className={`w-full px-3 py-2.5 rounded-xl flex items-center justify-between cursor-pointer ${
                  tab === "ai"
                    ? "bg-sky-500 text-slate-950 font-semibold"
                    : "text-slate-300 hover:bg-slate-800"
                }`}
              >
                <span className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4" />
                  {t.tabs.ai}
                </span>
                <span className="opacity-75">{t.tabs.aiBadge}</span>
              </button>

              <button
                type="button"
                onClick={() => setTab("leaks")}
                className={`w-full px-3 py-2.5 rounded-xl flex items-center justify-between cursor-pointer ${
                  tab === "leaks"
                    ? "bg-sky-500 text-slate-950 font-semibold"
                    : "text-slate-300 hover:bg-slate-800"
                }`}
              >
                <span className="flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4" />
                  {t.tabs.leaks}
                </span>
                <span className="opacity-75">{t.tabs.leaksBadge}</span>
              </button>

              <button
                type="button"
                onClick={() => setTab("mcp")}
                className={`w-full px-3 py-2.5 rounded-xl flex items-center justify-between cursor-pointer ${
                  tab === "mcp"
                    ? "bg-sky-500 text-slate-950 font-semibold"
                    : "text-slate-300 hover:bg-slate-800"
                }`}
              >
                <span className="flex items-center gap-2">
                  <Cpu className="w-4 h-4" />
                  {isMobileNative ? t.tabs.mcpMobile : t.tabs.mcp}
                </span>
                <span
                  className={
                    mcpStatus.running ? "text-emerald-400 font-bold" : "opacity-60"
                  }
                >
                  {mcpStatus.running ? "ON" : "OFF"}
                </span>
              </button>
            </nav>

            {/* Local Cache Stats */}
            <section className="bg-slate-900 border border-slate-800 rounded-2xl p-3 sm:p-4 space-y-2.5">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                {t.stats.title}
              </h2>
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-2 gap-2 text-xs">
                <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800">
                  <div className="text-slate-400">{t.stats.indexed}</div>
                  <div className="text-base font-semibold tabular-nums mt-0.5">
                    {stats.totalMessages.toLocaleString(locale)}
                  </div>
                </div>
                <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800">
                  <div className="text-slate-400">{t.stats.unread}</div>
                  <div className="text-base font-semibold tabular-nums mt-0.5 text-amber-400">
                    {stats.unreadMessages.toLocaleString(locale)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const nextFilter =
                      queryOpts.filter === "newsletter" ? "all" : "newsletter";
                    setQueryOpts((prev) => ({ ...prev, filter: nextFilter }));
                    setTab("triage");
                  }}
                  title={t.stats.newslettersTitle}
                  className={`p-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                    queryOpts.filter === "newsletter"
                      ? "bg-amber-950/50 border-amber-600/80"
                      : "bg-slate-950 border-slate-800 hover:border-slate-700"
                  }`}
                >
                  <div className="text-slate-400">{t.stats.newsletters}</div>
                  <div className="text-base font-semibold tabular-nums mt-0.5 text-amber-300">
                    {stats.newsletterMessages.toLocaleString(locale)}
                  </div>
                </button>
                <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800">
                  <div className="text-slate-400">{t.stats.senders}</div>
                  <div className="text-base font-semibold tabular-nums mt-0.5 text-sky-400">
                    {stats.uniqueSenders.toLocaleString(locale)}
                  </div>
                </div>
              </div>
            </section>
          </aside>

          {/* Main Tab Content */}
          <main className="lg:col-span-9">
            {tab === "inbox" && (
              <InboxView
                accounts={accounts}
                activeAccountId={activeAccountId}
                folders={folders}
                syncProgress={syncProgress}
                refreshTrigger={inboxRefreshNonce}
                onSyncAccount={async (accountId, folderPath, limit) => {
                  try {
                    await window.sortbox.accounts.sync(accountId, folderPath, limit);
                    await refreshData();
                  } catch (err) {
                    setBannerError(err instanceof Error ? err.message : String(err));
                  }
                }}
                onOpenCompose={(mode, replyTarget) =>
                  setComposeState({
                    open: true,
                    mode,
                    replyTarget: replyTarget ?? null,
                  })
                }
                onDataMutated={async () => {
                  await refreshData();
                }}
              />
            )}

            {tab === "triage" && (
              <TriageView
                accounts={accounts}
                activeAccountId={activeAccountId}
                folders={folders}
                senderGroups={senderGroups}
                syncProgress={syncProgress}
                queryOpts={queryOpts}
                onChangeQueryOpts={(next) => setQueryOpts(next)}
                onSyncAccount={async (accountId, folderPath, limit) => {
                  try {
                    await window.sortbox.accounts.sync(accountId, folderPath, limit);
                    await refreshData();
                  } catch (err) {
                    setBannerError(err instanceof Error ? err.message : String(err));
                  }
                }}
                onCreatePlan={async (selections) => {
                  try {
                    await window.sortbox.plans.createFromSenders({
                      title: `${t.triage.planTitlePrefix} ${new Date().toLocaleTimeString(locale)}`,
                      selections,
                    });
                    await refreshData();
                    setTab("plan");
                  } catch (err) {
                    setBannerError(err instanceof Error ? err.message : String(err));
                  }
                }}
                onUnsubscribeSender={async (group) => {
                  const res = await window.sortbox.emails.unsubscribe(
                    {
                      accountId: group.accountId,
                      folderPath: group.folderPath,
                      groupKey: group.groupKey,
                      fromAddr: group.fromAddr,
                      domain: group.domain,
                      matchBy: queryOpts.groupBy === "domain" ? "domain" : "sender",
                      unsubscribeUrl: group.unsubscribeUrl,
                      unsubscribeMailto: group.unsubscribeMailto,
                      unsubscribeOneClick: group.unsubscribeOneClick,
                      latestDateIso: group.latestDateIso,
                    },
                    { openBrowserIfNeeded: true },
                  );
                  await refreshData();
                  return res;
                }}
                onUnsubscribeBatch={async (groups) => {
                  const outcomes = [];
                  for (const group of groups) {
                    try {
                      const result = await window.sortbox.emails.unsubscribe(
                        {
                          accountId: group.accountId,
                          folderPath: group.folderPath,
                          groupKey: group.groupKey,
                          fromAddr: group.fromAddr,
                          domain: group.domain,
                          matchBy: queryOpts.groupBy === "domain" ? "domain" : "sender",
                          unsubscribeUrl: group.unsubscribeUrl,
                          unsubscribeMailto: group.unsubscribeMailto,
                          unsubscribeOneClick: group.unsubscribeOneClick,
                          latestDateIso: group.latestDateIso,
                        },
                        { openBrowserIfNeeded: false },
                      );
                      outcomes.push({ group, result });
                    } catch (err) {
                      outcomes.push({
                        group,
                        result: {
                          status: "error" as const,
                          verified: false,
                          method: "none" as const,
                          url: null,
                          message: err instanceof Error ? err.message : String(err),
                          unsubscribedAt: null,
                        },
                      });
                    }
                  }
                  await refreshData();
                  return outcomes;
                }}
                onMarkUnsubscribedManual={async (group, method, targetUrl) => {
                  const senderKey =
                    queryOpts.groupBy === "domain"
                      ? group.domain || group.groupKey
                      : group.fromAddr || group.groupKey;
                  await window.sortbox.emails.markUnsubscribed({
                    accountId: group.accountId,
                    senderKey,
                    status: "confirmed",
                    method,
                    targetUrl,
                    detail: t.triage.manualConfirmDetail,
                  });
                  await refreshData();
                }}
              />
            )}

            {tab === "plan" && (
              <PlanView
                plans={plans}
                rules={rules}
                history={history}
                planProgress={planProgress}
                onToggleMove={async (planId, moveId, checked) => {
                  await window.sortbox.plans.toggleMove(planId, moveId, checked);
                  await refreshData();
                }}
                onRemoveMove={async (planId, moveId) => {
                  await window.sortbox.plans.removeMove(planId, moveId);
                  await refreshData();
                }}
                onDeletePlan={async (planId) => {
                  await window.sortbox.plans.delete(planId);
                  await refreshData();
                }}
                onApplyPlan={async (planId) => {
                  try {
                    await window.sortbox.plans.apply(planId);
                    await refreshData();
                  } catch (err) {
                    setBannerError(err instanceof Error ? err.message : String(err));
                  }
                }}
                onSaveAsRules={async (plan) => {
                  await window.sortbox.rules.saveMovesAsRules(
                    plan.moves.filter((m) => m.checked),
                  );
                  await refreshData();
                }}
                onRunRules={async () => {
                  await window.sortbox.plans.createFromRules(activeAccountId);
                  await refreshData();
                }}
                onToggleRule={async (ruleId, enabled) => {
                  await window.sortbox.rules.toggle(ruleId, enabled);
                  await refreshData();
                }}
                onDeleteRule={async (ruleId) => {
                  await window.sortbox.rules.delete(ruleId);
                  await refreshData();
                }}
                onUndoHistory={async (historyId) => {
                  try {
                    await window.sortbox.history.undo(historyId);
                    await refreshData();
                  } catch (err) {
                    setBannerError(err instanceof Error ? err.message : String(err));
                  }
                }}
              />
            )}

            {tab === "ai" && (
              <AiExportView
                accounts={accounts}
                activeAccountId={activeAccountId}
                settings={settings}
                onSaveSettings={async (partial) => {
                  const updated = await window.sortbox.settings.save(partial);
                  setSettings(updated);
                }}
                onImportJsonPlan={async (accountId, rawJson) => {
                  await window.sortbox.plans.importJson(accountId, rawJson);
                  await refreshData();
                  setTab("plan");
                }}
                onRunBuiltinAi={async (accountId) => {
                  await window.sortbox.ai.runBuiltin(
                    accountId,
                    queryOpts.folderPath || "INBOX",
                  );
                  await refreshData();
                  setTab("plan");
                }}
              />
            )}

            {tab === "leaks" && (
              <LeakCheckView
                accounts={accounts}
                resultsByEmail={leakResults}
                onResultUpdated={(res) =>
                  setLeakResults((prev) => ({ ...prev, [res.email]: res }))
                }
              />
            )}

            {tab === "mcp" && (
              <McpSettingsView
                accounts={accounts}
                settings={settings}
                mcpStatus={mcpStatus}
                mcpActivity={mcpActivity}
                isMobileNative={isMobileNative}
                onSaveSettings={async (partial) => {
                  const updated = await window.sortbox.settings.save(partial);
                  setSettings(updated);
                  const st = await window.sortbox.mcp.status();
                  setMcpStatus(st);
                }}
                onEditAccount={openEditAccount}
                onDisconnectAccount={handleDisconnectAccount}
                onDeleteAccount={handleDeleteAccount}
                onTestSavedAccount={handleTestSavedAccount}
                onAddAccount={() => {
                  setEditingAccount(null);
                  setAddModalOpen(true);
                }}
              />
            )}
          </main>
        </div>
      </div>

      <ManageAccountsModal
        open={manageAccountsOpen}
        accounts={accounts}
        onClose={() => setManageAccountsOpen(false)}
        onAddNew={() => {
          setEditingAccount(null);
          setAddModalOpen(true);
        }}
        onEditAccount={openEditAccount}
        onDisconnectAccount={handleDisconnectAccount}
        onDeleteAccount={handleDeleteAccount}
        onTestSavedAccount={handleTestSavedAccount}
      />

      <AddAccountModal
        open={addModalOpen}
        editingAccount={editingAccount}
        defaultMicrosoftClientId={settings.microsoftClientId}
        onClose={() => {
          setAddModalOpen(false);
          setEditingAccount(null);
        }}
        onAccountAdded={async (account) => {
          setActiveAccountId(account.id);
          setQueryOpts((prev) => ({ ...prev, accountId: account.id }));
          await refreshData({ ...queryOpts, accountId: account.id });
        }}
      />

      <ComposeEmailModal
        open={composeState.open}
        mode={composeState.mode}
        accounts={accounts}
        defaultAccountId={activeAccountId === "all" ? undefined : activeAccountId}
        replyTarget={composeState.replyTarget}
        onClose={() =>
          setComposeState((prev) => ({ ...prev, open: false, replyTarget: null }))
        }
        onSend={handleSendEmail}
      />

      {/* Mobile Bottom Navigation Bar */}
      <nav className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-slate-900/95 backdrop-blur-md border-t border-slate-800 grid grid-cols-6 text-[10px] font-medium">
        <button
          type="button"
          onClick={() => setTab("inbox")}
          className={`py-2.5 px-0.5 flex flex-col items-center gap-1 cursor-pointer ${
            tab === "inbox" ? "text-sky-400 font-semibold" : "text-slate-400"
          }`}
        >
          <Mail className="w-4 h-4" />
          <span className="truncate max-w-full">{t.tabs.mobileInbox}</span>
        </button>
        <button
          type="button"
          onClick={() => setTab("triage")}
          className={`py-2.5 px-0.5 flex flex-col items-center gap-1 cursor-pointer ${
            tab === "triage" ? "text-sky-400 font-semibold" : "text-slate-400"
          }`}
        >
          <ListFilter className="w-4 h-4" />
          <span className="truncate max-w-full">{t.tabs.mobileTriage}</span>
        </button>
        <button
          type="button"
          onClick={() => setTab("plan")}
          className={`py-2.5 px-0.5 flex flex-col items-center gap-1 relative cursor-pointer ${
            tab === "plan" ? "text-sky-400 font-semibold" : "text-slate-400"
          }`}
        >
          <Layers className="w-4 h-4" />
          <span className="truncate max-w-full">
            {t.tabs.mobilePlan}
            {pendingMoveCount > 0 ? ` (${pendingMoveCount})` : ""}
          </span>
        </button>
        <button
          type="button"
          onClick={() => setTab("ai")}
          className={`py-2.5 px-0.5 flex flex-col items-center gap-1 cursor-pointer ${
            tab === "ai" ? "text-sky-400 font-semibold" : "text-slate-400"
          }`}
        >
          <Sparkles className="w-4 h-4" />
          <span className="truncate max-w-full">{t.tabs.mobileAi}</span>
        </button>
        <button
          type="button"
          onClick={() => setTab("leaks")}
          className={`py-2.5 px-0.5 flex flex-col items-center gap-1 cursor-pointer ${
            tab === "leaks" ? "text-sky-400 font-semibold" : "text-slate-400"
          }`}
        >
          <ShieldAlert className="w-4 h-4" />
          <span className="truncate max-w-full">{t.tabs.mobileLeaks}</span>
        </button>
        <button
          type="button"
          onClick={() => setTab("mcp")}
          className={`py-2.5 px-0.5 flex flex-col items-center gap-1 cursor-pointer ${
            tab === "mcp" ? "text-sky-400 font-semibold" : "text-slate-400"
          }`}
        >
          <Cpu className="w-4 h-4" />
          <span className="truncate max-w-full">
            {isMobileNative ? t.tabs.mobileSettings : t.tabs.mobileMcp}
          </span>
        </button>
      </nav>
    </div>
  );
}
