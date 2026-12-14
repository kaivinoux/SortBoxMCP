import React, { useEffect, useState } from "react";
import { Paperclip, Send, Trash2, X } from "lucide-react";
import {
  buildForwardSubject,
  buildQuotedMessageText,
  buildReplySubject,
} from "../../shared/emailHtmlSanitizer.js";
import { formatBytesLocalized } from "../../shared/i18n.js";
import type {
  ComposeAttachmentInput,
  EmailMessageDetail,
  MailAccount,
  SendEmailInput,
} from "../../shared/types.js";
import { useI18n } from "../i18n/I18nContext.js";

export type ComposeMode = "new" | "reply" | "replyAll" | "forward";

interface ComposeEmailModalProps {
  open: boolean;
  mode: ComposeMode;
  accounts: MailAccount[];
  defaultAccountId?: string;
  replyTarget?: EmailMessageDetail | null;
  onClose: () => void;
  onSend: (input: SendEmailInput) => Promise<void>;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const raw = typeof reader.result === "string" ? reader.result : "";
      const comma = raw.indexOf(",");
      resolve(comma >= 0 ? raw.slice(comma + 1) : raw);
    };
    reader.onerror = () => reject(reader.error || new Error("File read error"));
    reader.readAsDataURL(file);
  });
}

function deduplicateAddresses(rawList: string, selfEmail: string): string {
  const selfLower = selfEmail.trim().toLowerCase();
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const part of rawList.split(/[;,]/)) {
    const clean = part.trim();
    if (!clean) continue;
    const match = clean.match(/<([^<>]+)>/);
    const emailOnly = (match ? match[1] : clean).trim().toLowerCase();
    if (!emailOnly || emailOnly === selfLower || seen.has(emailOnly)) continue;
    seen.add(emailOnly);
    kept.push(clean);
  }
  return kept.join(", ");
}

export function ComposeEmailModal({
  open,
  mode,
  accounts,
  defaultAccountId,
  replyTarget = null,
  onClose,
  onSend,
}: ComposeEmailModalProps) {
  const { lang, t } = useI18n();
  const [accountId, setAccountId] = useState("");
  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [bcc, setBcc] = useState("");
  const [showCcBcc, setShowCcBcc] = useState(false);
  const [subject, setSubject] = useState("");
  const [textBody, setTextBody] = useState("");
  const [attachments, setAttachments] = useState<
    Array<ComposeAttachmentInput & { sizeBytes: number }>
  >([]);
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setAttachments([]);
    setBcc("");

    const preferredAccount =
      accounts.find((a) => a.id === (replyTarget?.accountId || defaultAccountId)) ||
      accounts[0];
    const pickedId = preferredAccount?.id || "";
    const selfEmail = preferredAccount?.email || "";
    setAccountId(pickedId);

    if (replyTarget && (mode === "reply" || mode === "replyAll")) {
      const primaryReply =
        replyTarget.replyToRaw || replyTarget.fromAddr || replyTarget.fromRaw;
      if (mode === "replyAll") {
        setTo(
          deduplicateAddresses(
            [primaryReply, replyTarget.toRaw].filter(Boolean).join(", "),
            selfEmail,
          ) || primaryReply,
        );
        const ccVal = deduplicateAddresses(replyTarget.ccRaw || "", selfEmail);
        setCc(ccVal);
        setShowCcBcc(Boolean(ccVal));
      } else {
        setTo(primaryReply);
        setCc("");
        setShowCcBcc(false);
      }
      setSubject(buildReplySubject(replyTarget.subject));
      setTextBody(buildQuotedMessageText(replyTarget, "reply"));
    } else if (replyTarget && mode === "forward") {
      setTo("");
      setCc("");
      setShowCcBcc(false);
      setSubject(buildForwardSubject(replyTarget.subject));
      setTextBody(buildQuotedMessageText(replyTarget, "forward"));
    } else {
      setTo("");
      setCc("");
      setShowCcBcc(false);
      setSubject("");
      setTextBody("");
    }
  }, [open, mode, replyTarget, defaultAccountId, accounts]);

  if (!open) return null;

  const modalTitle =
    mode === "reply"
      ? t.compose.titleReply
      : mode === "replyAll"
        ? t.compose.titleReplyAll
        : mode === "forward"
          ? t.compose.titleForward
          : t.compose.titleNew;

  async function handleAttachFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (!files.length) return;
    try {
      const added: Array<ComposeAttachmentInput & { sizeBytes: number }> = [];
      for (const f of files) {
        const b64 = await readFileAsBase64(f);
        added.push({
          filename: f.name,
          contentBase64: b64,
          contentType: f.type || "application/octet-stream",
          sizeBytes: f.size,
        });
      }
      setAttachments((prev) => [...prev, ...added]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!accountId || sending) return;
    setSending(true);
    setErrorMsg(null);
    try {
      await onSend({
        accountId,
        to,
        cc: cc.trim() || undefined,
        bcc: bcc.trim() || undefined,
        subject,
        textBody,
        ...(replyTarget && (mode === "reply" || mode === "replyAll") && replyTarget.messageId
          ? {
              inReplyTo: replyTarget.messageId,
              references: replyTarget.messageId,
            }
          : {}),
        ...(attachments.length
          ? {
              attachments: attachments.map(({ filename, contentBase64, contentType }) => ({
                filename,
                contentBase64,
                contentType,
              })),
            }
          : {}),
      });
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
      <div className="w-full max-w-2xl max-h-[92vh] overflow-y-auto bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-800">
          <h2 className="text-sm font-semibold text-slate-100">{modalTitle}</h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-slate-200 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 sm:p-5 space-y-3 text-xs">
          <div>
            <label className="block text-slate-400 mb-1">
              {t.compose.fromAccountLabel}
            </label>
            <select
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs outline-none focus:border-sky-500"
            >
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.label} ({acc.email})
                </option>
              ))}
            </select>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-slate-400">{t.compose.toLabel}</label>
              {!showCcBcc && (
                <button
                  type="button"
                  onClick={() => setShowCcBcc(true)}
                  className="text-[11px] text-sky-400 hover:underline cursor-pointer"
                >
                  {t.compose.showCcBcc}
                </button>
              )}
            </div>
            <input
              type="text"
              required
              value={to}
              onChange={(e) => setTo(e.target.value)}
              placeholder={t.compose.toPlaceholder}
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs outline-none focus:border-sky-500"
            />
          </div>

          {showCcBcc && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-slate-400 mb-1">
                  {t.compose.ccLabel}
                </label>
                <input
                  type="text"
                  value={cc}
                  onChange={(e) => setCc(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs outline-none focus:border-sky-500"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">
                  {t.compose.bccLabel}
                </label>
                <input
                  type="text"
                  value={bcc}
                  onChange={(e) => setBcc(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs outline-none focus:border-sky-500"
                />
              </div>
            </div>
          )}

          <div>
            <label className="block text-slate-400 mb-1">
              {t.compose.subjectLabel}
            </label>
            <input
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder={t.compose.subjectPlaceholder}
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs outline-none focus:border-sky-500"
            />
          </div>

          <div>
            <label className="block text-slate-400 mb-1">
              {t.compose.bodyLabel}
            </label>
            <textarea
              rows={9}
              value={textBody}
              onChange={(e) => setTextBody(e.target.value)}
              placeholder={t.compose.bodyPlaceholder}
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs leading-relaxed outline-none focus:border-sky-500"
            />
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 hover:bg-slate-800 text-slate-200 cursor-pointer">
                <Paperclip className="w-3.5 h-3.5 text-sky-400" />
                <span>{t.compose.attachBtn}</span>
                <input
                  type="file"
                  multiple
                  onChange={handleAttachFiles}
                  className="hidden"
                />
              </label>
              <span className="text-[11px] text-slate-500">
                {t.compose.attachmentsHint}
              </span>
            </div>

            {attachments.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {attachments.map((att, idx) => (
                  <div
                    key={`${att.filename}-${idx}`}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 text-[11px]"
                  >
                    <span className="truncate max-w-[180px] text-slate-200">
                      {att.filename}
                    </span>
                    <span className="text-slate-500">
                      ({formatBytesLocalized(att.sizeBytes, lang)})
                    </span>
                    <button
                      type="button"
                      title={t.compose.removeAttachment}
                      onClick={() =>
                        setAttachments((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="text-slate-400 hover:text-rose-400 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {errorMsg && (
            <div className="p-3 rounded-lg bg-rose-950/60 border border-rose-700 text-rose-200 text-xs">
              {errorMsg}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-lg border border-slate-700 hover:bg-slate-800 text-slate-300 cursor-pointer"
            >
              {t.compose.cancelBtn}
            </button>
            <button
              type="submit"
              disabled={sending || !accountId || !to.trim()}
              className="px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              <Send className="w-3.5 h-3.5" />
              {sending ? t.compose.sendingBtn : t.compose.sendBtn}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
