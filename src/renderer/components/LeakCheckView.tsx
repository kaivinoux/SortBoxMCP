import React, { useState } from "react";
import {
  AlertTriangle,
  ExternalLink,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { formatMessage } from "../../shared/i18n.js";
import { XPOSEDORNOT_PROVIDER_URL } from "../../shared/leakCheck.js";
import type { EmailLeakCheckResult, MailAccount } from "../../shared/types.js";
import { useI18n } from "../i18n/I18nContext.js";

interface LeakCheckViewProps {
  accounts: MailAccount[];
  resultsByEmail: Record<string, EmailLeakCheckResult>;
  onResultUpdated: (result: EmailLeakCheckResult) => void;
}

const HAVEIBEENPWNED_URL = "https://haveibeenpwned.com/";
const MOZILLA_MONITOR_URL = "https://monitor.mozilla.org/";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function LeakCheckView({
  accounts,
  resultsByEmail,
  onResultUpdated,
}: LeakCheckViewProps) {
  const { locale, t } = useI18n();
  const [customEmail, setCustomEmail] = useState("");
  const [checkingEmail, setCheckingEmail] = useState<string | null>(null);
  const [checkingAll, setCheckingAll] = useState(false);
  const [selectedEmail, setSelectedEmail] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  async function runCheck(rawEmail: string): Promise<EmailLeakCheckResult | null> {
    const clean = rawEmail.trim().toLowerCase();
    if (!clean) return null;
    setLocalError(null);
    setCheckingEmail(clean);
    try {
      const res = await window.sortbox.security.checkEmailLeaks(clean);
      onResultUpdated(res);
      setSelectedEmail(res.email);
      return res;
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setCheckingEmail(null);
    }
  }

  async function handleCheckAll() {
    if (!accounts.length || checkingAll) return;
    setCheckingAll(true);
    setLocalError(null);
    try {
      for (let i = 0; i < accounts.length; i++) {
        if (i > 0) {
          // Stay below XposedOrNot's 2 req/sec public limit
          await delay(650);
        }
        const res = await runCheck(accounts[i].email);
        if (res?.status === "rate_limited") {
          break;
        }
      }
    } finally {
      setCheckingAll(false);
    }
  }

  async function handleCustomSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!customEmail.trim() || checkingEmail || checkingAll) return;
    await runCheck(customEmail);
  }

  const allResults = Object.values(resultsByEmail).sort((a, b) =>
    b.checkedAt.localeCompare(a.checkedAt),
  );
  const activeResult =
    (selectedEmail && resultsByEmail[selectedEmail]) || allResults[0] || null;

  return (
    <div className="space-y-4">
      {/* Header + Explicit Consent Notice */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-sky-400" />
              {t.leaks.title}
            </h2>
            <p className="text-xs text-slate-400">{t.leaks.subtitle}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => window.sortbox.app.openExternal(HAVEIBEENPWNED_URL)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-700 bg-slate-950 hover:bg-slate-800 text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <span>Have I Been Pwned</span>
              <ExternalLink className="w-3 h-3 text-sky-400" />
            </button>
            <button
              type="button"
              onClick={() => window.sortbox.app.openExternal(MOZILLA_MONITOR_URL)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-700 bg-slate-950 hover:bg-slate-800 text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <span>Mozilla Monitor</span>
              <ExternalLink className="w-3 h-3 text-sky-400" />
            </button>
          </div>
        </div>

        <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-300 flex items-start gap-2.5">
          <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          <span>{t.leaks.privacyNotice}</span>
        </div>

        {localError && (
          <div className="p-2.5 rounded-lg bg-rose-950/60 border border-rose-700 text-rose-200 text-xs">
            {localError}
          </div>
        )}
      </div>

      {/* Connected Mailboxes */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            {formatMessage(t.leaks.connectedTitle, { count: accounts.length })}
          </h3>
          {accounts.length > 1 && (
            <button
              type="button"
              disabled={checkingAll || checkingEmail !== null}
              onClick={handleCheckAll}
              className="text-xs px-3 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${checkingAll ? "animate-spin" : ""}`}
              />
              {checkingAll ? t.leaks.checking : t.leaks.checkAllBtn}
            </button>
          )}
        </div>

        {accounts.length === 0 ? (
          <p className="text-xs text-slate-400">{t.leaks.noMailboxes}</p>
        ) : (
          <div className="space-y-2">
            {accounts.map((acc) => {
              const norm = acc.email.trim().toLowerCase();
              const res = resultsByEmail[norm];
              const isBusy = checkingEmail === norm;
              const isSelected = activeResult?.email === norm;

              return (
                <div
                  key={acc.id}
                  onClick={() => {
                    if (res) setSelectedEmail(norm);
                  }}
                  className={`p-3 rounded-xl border flex flex-wrap items-center justify-between gap-3 text-xs transition-colors ${
                    res ? "cursor-pointer" : ""
                  } ${
                    isSelected
                      ? "bg-slate-950 border-sky-600/80"
                      : "bg-slate-950 border-slate-800 hover:border-slate-700"
                  }`}
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="font-medium text-slate-100 truncate">
                      {acc.label}{" "}
                      <span className="text-slate-400 font-normal">
                        ({acc.email})
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      {!res && (
                        <span className="text-slate-500">
                          {t.leaks.statusNotChecked}
                        </span>
                      )}
                      {res?.status === "clean" && (
                        <span className="text-emerald-400 font-medium">
                          {t.leaks.statusCleanShort}
                        </span>
                      )}
                      {res?.status === "exposed" && (
                        <span className="text-rose-400 font-semibold">
                          {formatMessage(t.leaks.statusExposedShort, {
                            count: res.breachCount,
                          })}
                        </span>
                      )}
                      {res?.status === "rate_limited" && (
                        <span className="text-amber-300">
                          {t.leaks.statusRateLimitedShort}
                        </span>
                      )}
                      {res?.status === "error" && (
                        <span className="text-rose-300">
                          {t.leaks.statusErrorShort}
                        </span>
                      )}
                      {res && (
                        <span className="text-slate-500">
                          • {new Date(res.checkedAt).toLocaleTimeString(locale)}
                        </span>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={isBusy || checkingAll}
                    onClick={(e) => {
                      e.stopPropagation();
                      runCheck(acc.email);
                    }}
                    className="px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-slate-200 font-medium inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 text-sky-400 ${isBusy ? "animate-spin" : ""}`}
                    />
                    {isBusy
                      ? t.leaks.checking
                      : res
                        ? t.leaks.recheckBtn
                        : t.leaks.checkBtn}
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* Custom Email Input */}
        <form
          onSubmit={handleCustomSubmit}
          className="pt-2 border-t border-slate-800/80 flex flex-wrap sm:flex-nowrap gap-2"
        >
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="email"
              value={customEmail}
              onChange={(e) => setCustomEmail(e.target.value)}
              placeholder={t.leaks.customPlaceholder}
              className="w-full text-xs bg-slate-950 border border-slate-700 rounded-lg pl-8 pr-3 py-2 text-slate-100 placeholder:text-slate-500 outline-none focus:border-sky-500"
            />
          </div>
          <button
            type="submit"
            disabled={!customEmail.trim() || checkingEmail !== null || checkingAll}
            className="text-xs px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-100 font-semibold cursor-pointer"
          >
            {t.leaks.checkCustomBtn}
          </button>
        </form>
      </div>

      {/* Selected Result Details */}
      {activeResult && (
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-3">
          {activeResult.status === "clean" && (
            <div className="p-3.5 rounded-xl bg-emerald-950/40 border border-emerald-700/70 flex items-start gap-3">
              <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
              <div className="space-y-1 text-xs">
                <div className="font-semibold text-emerald-300">
                  {formatMessage(t.leaks.cleanTitle, {
                    email: activeResult.email,
                  })}
                </div>
                <p className="text-slate-300">{t.leaks.cleanBody}</p>
              </div>
            </div>
          )}

          {activeResult.status === "rate_limited" && (
            <div className="p-3.5 rounded-xl bg-amber-950/40 border border-amber-700/70 flex items-start gap-3 text-xs">
              <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-semibold text-amber-200">
                  {t.leaks.rateLimitTitle}
                </div>
                <p className="text-slate-300">
                  {activeResult.retryAfterSeconds
                    ? formatMessage(t.leaks.rateLimitBodyRetry, {
                        seconds: activeResult.retryAfterSeconds,
                      })
                    : t.leaks.rateLimitBody}
                </p>
              </div>
            </div>
          )}

          {activeResult.status === "error" && (
            <div className="p-3.5 rounded-xl bg-rose-950/40 border border-rose-700/70 text-xs text-rose-200 space-y-1">
              <div className="font-semibold">{t.leaks.errorTitle}</div>
              <p>{activeResult.errorMessage || t.leaks.statusErrorShort}</p>
            </div>
          )}

          {activeResult.status === "exposed" && (
            <div className="space-y-3">
              <div className="p-3.5 rounded-xl bg-rose-950/40 border border-rose-700/80 flex items-start gap-3">
                <ShieldAlert className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                <div className="space-y-1 text-xs">
                  <div className="font-semibold text-rose-200">
                    {formatMessage(t.leaks.exposedTitle, {
                      email: activeResult.email,
                      count: activeResult.breachCount,
                    })}
                    {activeResult.pasteCount > 0 && (
                      <span className="ml-2 px-1.5 py-0.5 rounded bg-rose-900/70 text-rose-200 text-[11px]">
                        {formatMessage(t.leaks.pastesBadge, {
                          count: activeResult.pasteCount,
                        })}
                      </span>
                    )}
                  </div>
                  <p className="text-slate-300">{t.leaks.adviceBody}</p>
                </div>
              </div>

              <div className="space-y-2">
                {activeResult.breaches.map((b) => (
                  <div
                    key={b.name}
                    className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-slate-100 text-sm">
                          {b.name}
                        </span>
                        {b.domain && (
                          <span className="text-slate-400">({b.domain})</span>
                        )}
                        {b.verified !== null && (
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                              b.verified
                                ? "bg-amber-950/70 text-amber-300 border border-amber-700/50"
                                : "bg-slate-900 text-slate-400 border border-slate-700"
                            }`}
                          >
                            {b.verified
                              ? t.leaks.verifiedBadge
                              : t.leaks.unverifiedBadge}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                        {b.breachedDate && (
                          <span>
                            {t.leaks.dateLabel}: {b.breachedDate}
                          </span>
                        )}
                        {b.exposedRecords && (
                          <span>
                            •{" "}
                            {formatMessage(t.leaks.recordsLabel, {
                              count: b.exposedRecords.toLocaleString(locale),
                            })}
                          </span>
                        )}
                      </div>
                    </div>

                    {(b.industry || b.passwordRisk) && (
                      <div className="flex flex-wrap gap-3 text-[11px] text-slate-400">
                        {b.industry && (
                          <span>
                            {t.leaks.industryLabel}: {b.industry}
                          </span>
                        )}
                        {b.passwordRisk && (
                          <span>
                            {t.leaks.passwordRiskLabel}:{" "}
                            <span className="text-amber-300">
                              {b.passwordRisk}
                            </span>
                          </span>
                        )}
                      </div>
                    )}

                    {b.exposedData.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {b.exposedData.map((d) => (
                          <span
                            key={d}
                            className="px-2 py-0.5 rounded-md bg-slate-900 border border-slate-700 text-slate-200 text-[11px]"
                          >
                            {d}
                          </span>
                        ))}
                      </div>
                    )}

                    {b.description && (
                      <p className="text-slate-300 leading-relaxed">
                        {b.description}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Checked emails switcher if multiple were checked */}
          {allResults.length > 1 && (
            <div className="pt-2 border-t border-slate-800/80 flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="text-slate-500 mr-1">{t.leaks.checkedListLabel}</span>
              {allResults.map((r) => (
                <button
                  key={r.email}
                  type="button"
                  onClick={() => setSelectedEmail(r.email)}
                  className={`px-2 py-1 rounded-md border cursor-pointer ${
                    activeResult.email === r.email
                      ? "bg-sky-500/20 border-sky-500/60 text-sky-200"
                      : "bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {r.email} ({r.status === "exposed" ? r.breachCount : 0})
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Mandatory Attribution Footer */}
      <div className="text-center text-[11px] text-slate-500">
        {t.leaks.attributionPrefix}{" "}
        <button
          type="button"
          onClick={() =>
            window.sortbox.app.openExternal(XPOSEDORNOT_PROVIDER_URL)
          }
          className="text-sky-400 hover:underline cursor-pointer"
        >
          XposedOrNot
        </button>
      </div>
    </div>
  );
}
