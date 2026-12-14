import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  ArrowLeft,
  Download,
  Eye,
  EyeOff,
  FolderInput,
  Forward,
  ImageOff,
  Mail,
  MailOpen,
  Paperclip,
  PenSquare,
  RefreshCw,
  Reply,
  ReplyAll,
  Search,
  Star,
  Trash2,
} from "lucide-react";
import { sanitizeEmailHtml, stripHtmlToText } from "../../shared/emailHtmlSanitizer.js";
import {
  SPECIAL_ARCHIVE,
  SPECIAL_TRASH,
  isTrashDestination,
} from "../../shared/folders.js";
import { formatBytesLocalized, formatMessage } from "../../shared/i18n.js";
import type {
  EmailHeaderRecord,
  EmailMessageDetail,
  FolderInfo,
  InboxFilterMode,
  MailAccount,
  SyncProgressEvent,
} from "../../shared/types.js";
import { useI18n } from "../i18n/I18nContext.js";
import type { ComposeMode } from "./ComposeEmailModal.js";

interface InboxViewProps {
  accounts: MailAccount[];
  activeAccountId: string;
  folders: FolderInfo[];
  syncProgress: SyncProgressEvent | null;
  refreshTrigger: number;
  onSyncAccount: (accountId: string, folderPath: string, limit: number) => Promise<void>;
  onOpenCompose: (mode: ComposeMode, replyTarget?: EmailMessageDetail | null) => void;
  onDataMutated: () => Promise<void>;
}

function messageKey(m: Pick<EmailHeaderRecord, "accountId" | "folderPath" | "uid">): string {
  return `${m.accountId}::${m.folderPath}::${m.uid}`;
}

export function InboxView({
  accounts,
  activeAccountId,
  folders,
  syncProgress,
  refreshTrigger,
  onSyncAccount,
  onOpenCompose,
  onDataMutated,
}: InboxViewProps) {
  const { lang, locale, t } = useI18n();
  const [folderPath, setFolderPath] = useState("INBOX");
  const [filter, setFilter] = useState<InboxFilterMode>("all");
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(100);

  const [items, setItems] = useState<EmailHeaderRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [unreadTotal, setUnreadTotal] = useState(0);
  const [listLoading, setListLoading] = useState(false);

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<EmailMessageDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [showExternalImages, setShowExternalImages] = useState(false);
  const [viewMode, setViewMode] = useState<"html" | "text">("html");
  const [iframeHeight, setIframeHeight] = useState(320);

  const [syncing, setSyncing] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [savingAttId, setSavingAttId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const accountById = useMemo(() => {
    const map = new Map<string, MailAccount>();
    for (const a of accounts) map.set(a.id, a);
    return map;
  }, [accounts]);

  const folderOptions = useMemo(() => {
    const map = new Map<string, { path: string; unseen: number; specialUse: string | null }>();
    map.set("INBOX", { path: "INBOX", unseen: 0, specialUse: "\\Inbox" });
    for (const f of folders) {
      const prev = map.get(f.rawPath);
      if (prev) {
        prev.unseen += f.unseenMessages;
      } else {
        map.set(f.rawPath, {
          path: f.rawPath,
          unseen: f.unseenMessages,
          specialUse: f.specialUse,
        });
      }
    }
    return Array.from(map.values());
  }, [folders]);

  const loadList = useCallback(async () => {
    if (!accounts.length) {
      setItems([]);
      setTotal(0);
      setUnreadTotal(0);
      return;
    }
    setListLoading(true);
    try {
      const res = await window.sortbox.emails.list({
        accountId: activeAccountId,
        folderPath,
        search,
        filter,
        limit,
        offset: 0,
      });
      setItems(res.items);
      setTotal(res.total);
      setUnreadTotal(res.unreadTotal);
    } catch (err) {
      setFeedback({
        kind: "error",
        text: `${t.inbox.loadErrorPrefix} ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setListLoading(false);
    }
  }, [accounts.length, activeAccountId, folderPath, search, filter, limit, t.inbox.loadErrorPrefix]);

  useEffect(() => {
    loadList();
  }, [loadList, refreshTrigger]);

  const openMessage = useCallback(
    async (header: EmailHeaderRecord) => {
      const key = messageKey(header);
      setSelectedKey(key);
      setSelectedDetail(null);
      setShowExternalImages(false);
      setViewMode("html");
      setIframeHeight(280);
      setFeedback(null);
      setDetailLoading(true);
      try {
        const detail = await window.sortbox.emails.getBody({
          accountId: header.accountId,
          folderPath: header.folderPath,
          uid: header.uid,
          markSeen: true,
        });
        setSelectedDetail(detail);
        if (!detail.htmlBody && detail.textBody) {
          setViewMode("text");
        }
        if (!header.seen && detail.seen) {
          setItems((prev) =>
            prev.map((m) => (messageKey(m) === key ? { ...m, seen: true } : m)),
          );
          setUnreadTotal((u) => Math.max(0, u - 1));
          onDataMutated().catch(() => {});
        }
      } catch (err) {
        setFeedback({
          kind: "error",
          text: `${t.inbox.loadErrorPrefix} ${err instanceof Error ? err.message : String(err)}`,
        });
      } finally {
        setDetailLoading(false);
      }
    },
    [onDataMutated, t.inbox.loadErrorPrefix],
  );

  const sanitizedViewer = useMemo(() => {
    if (!selectedDetail?.htmlBody) {
      return { documentHtml: "", hasExternalImages: false };
    }
    return sanitizeEmailHtml(selectedDetail.htmlBody, showExternalImages);
  }, [selectedDetail?.htmlBody, showExternalImages]);

  const handleIframeLoad = useCallback(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    try {
      const doc = iframe.contentDocument;
      if (!doc) return;
      const measured = Math.max(
        doc.documentElement?.scrollHeight || 0,
        doc.body?.scrollHeight || 0,
        240,
      );
      setIframeHeight(Math.min(measured + 16, 4000));

      doc.onclick = (ev: MouseEvent) => {
        const target = ev.target as HTMLElement | null;
        const anchor = target?.closest("a") as HTMLAnchorElement | null;
        if (!anchor) return;
        const href = anchor.getAttribute("href");
        if (!href || href.startsWith("#")) return;
        ev.preventDefault();
        window.sortbox.app.openExternal(href).catch(() => {});
      };
    } catch {
      // Cross-origin fallback
    }
  }, []);

  async function handleSync() {
    const targets =
      activeAccountId === "all"
        ? accounts
        : accounts.filter((a) => a.id === activeAccountId);
    if (!targets.length) return;
    setSyncing(true);
    setFeedback(null);
    try {
      for (const acc of targets) {
        await onSyncAccount(acc.id, folderPath, 1000);
      }
      await loadList();
    } catch (err) {
      setFeedback({
        kind: "error",
        text: `${t.inbox.actionErrorPrefix} ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setSyncing(false);
    }
  }

  async function handleToggleSeen(msg: EmailHeaderRecord | EmailMessageDetail, nextSeen: boolean) {
    setBusyAction(true);
    setFeedback(null);
    try {
      await window.sortbox.emails.setFlags({
        accountId: msg.accountId,
        folderPath: msg.folderPath,
        uid: msg.uid,
        seen: nextSeen,
      });
      const k = messageKey(msg);
      setItems((prev) => prev.map((m) => (messageKey(m) === k ? { ...m, seen: nextSeen } : m)));
      if (selectedDetail && messageKey(selectedDetail) === k) {
        setSelectedDetail((prev) => (prev ? { ...prev, seen: nextSeen } : prev));
      }
      await loadList();
      await onDataMutated();
    } catch (err) {
      setFeedback({
        kind: "error",
        text: `${t.inbox.actionErrorPrefix} ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setBusyAction(false);
    }
  }

  async function handleToggleFlagged(
    msg: EmailHeaderRecord | EmailMessageDetail,
    nextFlagged: boolean,
  ) {
    setBusyAction(true);
    setFeedback(null);
    try {
      await window.sortbox.emails.setFlags({
        accountId: msg.accountId,
        folderPath: msg.folderPath,
        uid: msg.uid,
        flagged: nextFlagged,
      });
      const k = messageKey(msg);
      setItems((prev) =>
        prev.map((m) => (messageKey(m) === k ? { ...m, flagged: nextFlagged } : m)),
      );
      if (selectedDetail && messageKey(selectedDetail) === k) {
        setSelectedDetail((prev) => (prev ? { ...prev, flagged: nextFlagged } : prev));
      }
    } catch (err) {
      setFeedback({
        kind: "error",
        text: `${t.inbox.actionErrorPrefix} ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setBusyAction(false);
    }
  }

  async function handleMoveSingle(detail: EmailMessageDetail, destFolder: string) {
    if (!destFolder) return;
    setBusyAction(true);
    setFeedback(null);
    try {
      await window.sortbox.emails.moveSingle({
        accountId: detail.accountId,
        sourceFolder: detail.folderPath,
        uid: detail.uid,
        destFolder,
      });
      setSelectedKey(null);
      setSelectedDetail(null);
      await loadList();
      await onDataMutated();
    } catch (err) {
      setFeedback({
        kind: "error",
        text: `${t.inbox.actionErrorPrefix} ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setBusyAction(false);
    }
  }

  async function handleDelete(detail: EmailMessageDetail) {
    const activeFolderObj = folders.find(
      (f) => f.accountId === detail.accountId && f.rawPath === detail.folderPath,
    );
    const inTrash =
      isTrashDestination(detail.folderPath) ||
      activeFolderObj?.specialUse?.toLowerCase() === "\\trash";

    if (inTrash) {
      if (!window.confirm(t.inbox.confirmDeleteForever)) return;
      setBusyAction(true);
      setFeedback(null);
      try {
        await window.sortbox.emails.deleteForever({
          accountId: detail.accountId,
          folderPath: detail.folderPath,
          uid: detail.uid,
        });
        setSelectedKey(null);
        setSelectedDetail(null);
        await loadList();
        await onDataMutated();
      } catch (err) {
        setFeedback({
          kind: "error",
          text: `${t.inbox.actionErrorPrefix} ${err instanceof Error ? err.message : String(err)}`,
        });
      } finally {
        setBusyAction(false);
      }
      return;
    }

    await handleMoveSingle(detail, SPECIAL_TRASH);
  }

  async function handleSaveAttachment(detail: EmailMessageDetail, attId: string) {
    setSavingAttId(attId);
    setFeedback(null);
    try {
      const res = await window.sortbox.emails.saveAttachment({
        accountId: detail.accountId,
        folderPath: detail.folderPath,
        uid: detail.uid,
        attachmentId: attId,
      });
      if (res.saved && res.filePath) {
        setFeedback({
          kind: "ok",
          text: formatMessage(t.inbox.savedNotice, { path: res.filePath }),
        });
      }
    } catch (err) {
      setFeedback({
        kind: "error",
        text: `${t.inbox.actionErrorPrefix} ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setSavingAttId(null);
    }
  }

  function formatShortDate(dateIso: string): string {
    if (!dateIso) return "";
    const d = new Date(dateIso);
    if (Number.isNaN(d.getTime())) return "";
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    if (sameDay) {
      return d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
    }
    if (d.getFullYear() === now.getFullYear()) {
      return d.toLocaleDateString(locale, { day: "2-digit", month: "short" });
    }
    return d.toLocaleDateString(locale);
  }

  const moveTargets = useMemo(() => {
    if (!selectedDetail) return [];
    const seen = new Set<string>();
    const list: string[] = [];
    for (const f of folders) {
      if (
        f.accountId === selectedDetail.accountId &&
        f.rawPath !== selectedDetail.folderPath &&
        !seen.has(f.rawPath)
      ) {
        seen.add(f.rawPath);
        list.push(f.rawPath);
      }
    }
    return list;
  }, [folders, selectedDetail]);

  const activeAccountHasMultiRecipients = useMemo(() => {
    if (!selectedDetail) return false;
    if (selectedDetail.ccRaw.trim()) return true;
    return selectedDetail.toRaw.split(/[;,]/).filter((s) => s.trim()).length > 1;
  }, [selectedDetail]);

  const isSelectedInTrash = useMemo(() => {
    if (!selectedDetail) return false;
    const f = folders.find(
      (item) =>
        item.accountId === selectedDetail.accountId &&
        item.rawPath === selectedDetail.folderPath,
    );
    return (
      isTrashDestination(selectedDetail.folderPath) ||
      f?.specialUse?.toLowerCase() === "\\trash"
    );
  }, [folders, selectedDetail]);

  return (
    <div className="space-y-4">
      {/* Top Toolbar */}
      <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <Mail className="w-4 h-4 text-sky-400" />
              {t.inbox.title}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">{t.inbox.subtitle}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={folderPath}
              onChange={(e) => {
                setFolderPath(e.target.value);
                setLimit(100);
                setSelectedKey(null);
                setSelectedDetail(null);
              }}
              className="text-xs bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 outline-none"
            >
              {folderOptions.map((f) => (
                <option key={f.path} value={f.path}>
                  {f.path}
                  {f.unseen > 0 ? ` (${f.unseen})` : ""}
                </option>
              ))}
            </select>

            <button
              type="button"
              disabled={syncing || accounts.length === 0}
              onClick={handleSync}
              className="px-3 py-2 rounded-lg border border-slate-700 bg-slate-950 hover:bg-slate-800 text-slate-200 font-medium text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
              {syncing ? t.inbox.syncingBtn : t.inbox.syncBtn}
            </button>

            <button
              type="button"
              disabled={accounts.length === 0}
              onClick={() => onOpenCompose("new")}
              className="px-3.5 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              <PenSquare className="w-3.5 h-3.5" />
              {t.inbox.composeBtn}
            </button>
          </div>
        </div>

        {/* Search & Quick Filters */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t.inbox.searchPlaceholder}
              className="w-full bg-slate-950 border border-slate-700 rounded-lg pl-8 pr-3 py-1.5 text-xs outline-none focus:border-sky-500"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {(
              [
                { id: "all", label: t.inbox.filterAll },
                { id: "unread", label: `${t.inbox.filterUnread}${unreadTotal > 0 ? ` (${unreadTotal})` : ""}` },
                { id: "flagged", label: t.inbox.filterFlagged },
                { id: "newsletter", label: t.inbox.filterNewsletter },
              ] as Array<{ id: InboxFilterMode; label: string }>
            ).map((btn) => (
              <button
                key={btn.id}
                type="button"
                onClick={() => setFilter(btn.id)}
                className={`px-2.5 py-1.5 rounded-lg border cursor-pointer ${
                  filter === btn.id
                    ? "bg-sky-500/20 border-sky-500 text-sky-200 font-semibold"
                    : "border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200"
                }`}
              >
                {btn.label}
              </button>
            ))}
          </div>
        </div>

        {syncProgress && syncProgress.status !== "done" && (
          <div className="p-2.5 rounded-xl bg-slate-950 border border-sky-900/70 text-xs flex items-center justify-between">
            <span className="text-sky-300">
              {syncProgress.message || `${syncProgress.folderPath}...`}
            </span>
            <span className="tabular-nums text-slate-400">
              {syncProgress.fetched} / {syncProgress.total}
            </span>
          </div>
        )}

        {feedback && (
          <div
            className={`p-2.5 rounded-xl text-xs border flex items-center justify-between gap-2 ${
              feedback.kind === "ok"
                ? "bg-emerald-950/50 border-emerald-700 text-emerald-200"
                : "bg-rose-950/50 border-rose-700 text-rose-200"
            }`}
          >
            <span>{feedback.text}</span>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="underline shrink-0 cursor-pointer"
            >
              {t.header.close}
            </button>
          </div>
        )}
      </section>

      {/* Empty state if no account */}
      {accounts.length === 0 ? (
        <section className="bg-slate-900 border border-slate-800 rounded-2xl p-8 text-center text-xs text-slate-400">
          {t.inbox.emptyNoAccount}
        </section>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* Left Column: Message List */}
          <section
            className={`lg:col-span-5 bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden ${
              selectedKey ? "hidden lg:block" : "block"
            }`}
          >
            {items.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">
                {listLoading ? "..." : t.inbox.emptyNoMessages}
              </div>
            ) : (
              <div className="divide-y divide-slate-800/80 max-h-[70vh] overflow-y-auto">
                {items.map((msg) => {
                  const key = messageKey(msg);
                  const isActive = key === selectedKey;
                  const acc = accountById.get(msg.accountId);
                  return (
                    <div
                      key={key}
                      onClick={() => openMessage(msg)}
                      className={`px-3.5 py-3 cursor-pointer transition-colors ${
                        isActive
                          ? "bg-sky-500/15 border-l-2 border-l-sky-400"
                          : "hover:bg-slate-800/60"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              msg.seen ? "bg-transparent" : "bg-sky-400"
                            }`}
                          />
                          <span
                            className={`text-xs truncate ${
                              msg.seen
                                ? "text-slate-300 font-normal"
                                : "text-slate-100 font-semibold"
                            }`}
                          >
                            {msg.fromName || msg.fromAddr || msg.fromRaw || "?"}
                          </span>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="text-[11px] text-slate-500 tabular-nums">
                            {formatShortDate(msg.dateIso)}
                          </span>
                          <button
                            type="button"
                            title={msg.flagged ? t.inbox.unstarBtn : t.inbox.starBtn}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleFlagged(msg, !msg.flagged);
                            }}
                            className={`p-0.5 rounded cursor-pointer ${
                              msg.flagged
                                ? "text-amber-400"
                                : "text-slate-600 hover:text-slate-300"
                            }`}
                          >
                            <Star
                              className="w-3.5 h-3.5"
                              fill={msg.flagged ? "currentColor" : "none"}
                            />
                          </button>
                        </div>
                      </div>

                      <div
                        className={`text-xs mt-1 truncate pl-4 ${
                          msg.seen ? "text-slate-400" : "text-slate-100 font-medium"
                        }`}
                      >
                        {msg.subject || t.inbox.noSubject}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 mt-1 pl-4">
                        {activeAccountId === "all" && acc && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 text-slate-400 truncate max-w-[160px]">
                            {acc.email}
                          </span>
                        )}
                        {msg.hasUnsubscribe && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-950/60 border border-amber-800/60 text-amber-300">
                            Newsletter
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}

                {items.length < total && (
                  <div className="p-3 text-center">
                    <button
                      type="button"
                      onClick={() => setLimit((prev) => prev + 100)}
                      className="text-xs px-3 py-1.5 rounded-lg border border-slate-700 hover:bg-slate-800 text-sky-300 cursor-pointer"
                    >
                      {formatMessage(t.inbox.loadMoreBtn, {
                        count: total - items.length,
                      })}
                    </button>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Right Column: Email Reader */}
          <section
            className={`lg:col-span-7 bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden ${
              selectedKey ? "block" : "hidden lg:block"
            }`}
          >
            {!selectedKey ? (
              <div className="p-10 text-center text-xs text-slate-400">
                {t.inbox.selectPrompt}
              </div>
            ) : detailLoading ? (
              <div className="p-8 text-center text-xs text-sky-300">
                {t.inbox.loadingBody}
              </div>
            ) : !selectedDetail ? (
              <div className="p-6 space-y-3">
                <button
                  type="button"
                  onClick={() => setSelectedKey(null)}
                  className="lg:hidden text-xs px-2.5 py-1.5 rounded-lg border border-slate-700 text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  {t.inbox.backToList}
                </button>
              </div>
            ) : (
              <div className="divide-y divide-slate-800">
                {/* Action Bar */}
                <div className="p-3 sm:p-4 flex flex-wrap items-center justify-between gap-2 bg-slate-950/60">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedKey(null);
                        setSelectedDetail(null);
                      }}
                      className="lg:hidden px-2.5 py-1.5 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      {t.inbox.backToList}
                    </button>

                    <button
                      type="button"
                      onClick={() => onOpenCompose("reply", selectedDetail)}
                      className="px-2.5 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Reply className="w-3.5 h-3.5" />
                      {t.inbox.replyBtn}
                    </button>

                    {activeAccountHasMultiRecipients && (
                      <button
                        type="button"
                        onClick={() => onOpenCompose("replyAll", selectedDetail)}
                        className="px-2.5 py-1.5 rounded-lg border border-slate-700 hover:bg-slate-800 text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <ReplyAll className="w-3.5 h-3.5" />
                        {t.inbox.replyAllBtn}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onOpenCompose("forward", selectedDetail)}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-700 hover:bg-slate-800 text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Forward className="w-3.5 h-3.5" />
                      {t.inbox.forwardBtn}
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() =>
                        handleToggleSeen(selectedDetail, !selectedDetail.seen)
                      }
                      title={
                        selectedDetail.seen ? t.inbox.markUnreadBtn : t.inbox.markReadBtn
                      }
                      className="px-2.5 py-1.5 rounded-lg border border-slate-700 hover:bg-slate-800 text-slate-200 inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                    >
                      {selectedDetail.seen ? (
                        <EyeOff className="w-3.5 h-3.5" />
                      ) : (
                        <MailOpen className="w-3.5 h-3.5" />
                      )}
                      <span className="hidden sm:inline">
                        {selectedDetail.seen
                          ? t.inbox.markUnreadBtn
                          : t.inbox.markReadBtn}
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() =>
                        handleToggleFlagged(selectedDetail, !selectedDetail.flagged)
                      }
                      title={
                        selectedDetail.flagged ? t.inbox.unstarBtn : t.inbox.starBtn
                      }
                      className={`p-1.5 rounded-lg border border-slate-700 hover:bg-slate-800 cursor-pointer disabled:opacity-40 ${
                        selectedDetail.flagged ? "text-amber-400" : "text-slate-300"
                      }`}
                    >
                      <Star
                        className="w-3.5 h-3.5"
                        fill={selectedDetail.flagged ? "currentColor" : "none"}
                      />
                    </button>

                    {!isSelectedInTrash && (
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={() =>
                          handleMoveSingle(selectedDetail, SPECIAL_ARCHIVE)
                        }
                        title={t.inbox.archiveBtn}
                        className="px-2.5 py-1.5 rounded-lg border border-slate-700 hover:bg-slate-800 text-slate-200 inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                      >
                        <Archive className="w-3.5 h-3.5 text-emerald-400" />
                        <span className="hidden sm:inline">{t.inbox.archiveBtn}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() => handleDelete(selectedDetail)}
                      title={
                        isSelectedInTrash
                          ? t.inbox.deleteForeverBtn
                          : t.inbox.deleteBtn
                      }
                      className="px-2.5 py-1.5 rounded-lg border border-rose-800/70 bg-rose-950/40 hover:bg-rose-900/60 text-rose-200 inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">
                        {isSelectedInTrash
                          ? t.inbox.deleteForeverBtn
                          : t.inbox.deleteBtn}
                      </span>
                    </button>

                    {moveTargets.length > 0 && (
                      <div className="inline-flex items-center gap-1">
                        <FolderInput className="w-3.5 h-3.5 text-slate-400 hidden sm:block" />
                        <select
                          aria-label={t.inbox.moveToPlaceholder}
                          value=""
                          disabled={busyAction}
                          onChange={(e) => {
                            if (e.target.value) {
                              handleMoveSingle(selectedDetail, e.target.value);
                            }
                          }}
                          className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs outline-none cursor-pointer max-w-[140px]"
                        >
                          <option value="">{t.inbox.moveToPlaceholder}</option>
                          {moveTargets.map((path) => (
                            <option key={path} value={path}>
                              {path}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                </div>

                {/* Email Headers */}
                <div className="p-4 space-y-2">
                  <h3 className="text-base font-semibold text-slate-100 leading-snug">
                    {selectedDetail.subject || t.inbox.noSubject}
                  </h3>
                  <div className="text-xs text-slate-300 space-y-1">
                    <div>
                      <span className="text-slate-500 mr-1.5">
                        {t.inbox.fromLabel}
                      </span>
                      <span className="font-medium text-slate-100">
                        {selectedDetail.fromRaw}
                      </span>
                    </div>
                    {selectedDetail.toRaw && (
                      <div>
                        <span className="text-slate-500 mr-1.5">
                          {t.inbox.toLabel}
                        </span>
                        <span>{selectedDetail.toRaw}</span>
                      </div>
                    )}
                    {selectedDetail.ccRaw && (
                      <div>
                        <span className="text-slate-500 mr-1.5">
                          {t.inbox.ccLabel}
                        </span>
                        <span>{selectedDetail.ccRaw}</span>
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
                      <span>
                        {t.inbox.dateLabel}{" "}
                        {selectedDetail.dateIso
                          ? new Date(selectedDetail.dateIso).toLocaleString(locale)
                          : "-"}
                      </span>
                      <span>
                        ({formatBytesLocalized(selectedDetail.sizeBytes, lang)})
                      </span>
                    </div>
                  </div>
                </div>

                {/* Privacy Remote Images Banner */}
                {sanitizedViewer.hasExternalImages && !showExternalImages && (
                  <div className="px-4 py-2.5 bg-amber-950/40 border-amber-800/60 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-amber-200 flex items-center gap-2">
                      <ImageOff className="w-4 h-4 text-amber-400 shrink-0" />
                      {t.inbox.imagesBlockedBanner}
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowExternalImages(true)}
                      className="px-2.5 py-1 rounded-lg bg-amber-500/20 border border-amber-500/50 text-amber-200 hover:bg-amber-500/30 font-medium inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      {t.inbox.showImagesBtn}
                    </button>
                  </div>
                )}

                {/* Rich HTML / Text Switch */}
                {selectedDetail.htmlBody && selectedDetail.textBody && (
                  <div className="px-4 py-2 bg-slate-950/40 flex items-center gap-2 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setViewMode("html")}
                      className={`px-2 py-1 rounded border cursor-pointer ${
                        viewMode === "html"
                          ? "bg-sky-500/20 border-sky-500 text-sky-200 font-semibold"
                          : "border-slate-800 text-slate-400"
                      }`}
                    >
                      {t.inbox.viewHtml}
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewMode("text")}
                      className={`px-2 py-1 rounded border cursor-pointer ${
                        viewMode === "text"
                          ? "bg-sky-500/20 border-sky-500 text-sky-200 font-semibold"
                          : "border-slate-800 text-slate-400"
                      }`}
                    >
                      {t.inbox.viewText}
                    </button>
                  </div>
                )}

                {/* Email Content */}
                <div className="p-3 sm:p-4">
                  {viewMode === "html" && selectedDetail.htmlBody ? (
                    <iframe
                      ref={iframeRef}
                      title={selectedDetail.subject || "Email"}
                      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
                      srcDoc={sanitizedViewer.documentHtml}
                      onLoad={handleIframeLoad}
                      style={{ height: `${iframeHeight}px` }}
                      className="w-full rounded-xl border border-slate-800 bg-white"
                    />
                  ) : (
                    <pre className="whitespace-pre-wrap break-words text-xs sm:text-sm leading-relaxed text-slate-200 font-sans bg-slate-950 border border-slate-800 rounded-xl p-4">
                      {selectedDetail.textBody?.trim() ||
                        stripHtmlToText(selectedDetail.htmlBody) ||
                        t.inbox.emptyBody}
                    </pre>
                  )}
                </div>

                {/* Attachments */}
                {selectedDetail.attachments.length > 0 && (
                  <div className="p-4 space-y-2 bg-slate-950/50">
                    <div className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                      <Paperclip className="w-3.5 h-3.5 text-sky-400" />
                      {formatMessage(t.inbox.attachmentsTitle, {
                        count: selectedDetail.attachments.length,
                      })}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {selectedDetail.attachments.map((att) => (
                        <div
                          key={att.id}
                          className="flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="text-slate-200 font-medium truncate max-w-[200px]">
                              {att.filename}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {formatBytesLocalized(att.sizeBytes, lang)}
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={savingAttId === att.id}
                            onClick={() => handleSaveAttachment(selectedDetail, att.id)}
                            className="px-2.5 py-1 rounded-lg bg-sky-500/20 border border-sky-500/40 hover:bg-sky-500/30 text-sky-200 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            <Download className="w-3 h-3" />
                            {savingAttId === att.id
                              ? t.inbox.downloadingBtn
                              : t.inbox.downloadBtn}
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
