import type { EmailLeakCheckResult, LeakBreachRecord } from "./types.js";

export const XPOSEDORNOT_PROVIDER_URL = "https://xposedornot.com";
const XPOSEDORNOT_ANALYTICS_BASE =
  "https://api.xposedornot.com/v1/breach-analytics";

const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface RawHttpLeakResponse {
  status: number;
  body: string;
  retryAfter?: string | null;
}

/**
 * Validates and normalizes an email address before querying external leak checks.
 */
export function normalizeEmailForLeakCheck(rawEmail: string): string {
  const clean = rawEmail.trim().toLowerCase();
  if (!clean || clean.length > 320 || !SIMPLE_EMAIL_RE.test(clean)) {
    throw new Error("Invalid email address.");
  }
  return clean;
}

/**
 * Builds the XposedOrNot free breach-analytics lookup URL for a normalized email.
 */
export function buildXposedOrNotUrl(rawEmail: string): string {
  const email = normalizeEmailForLeakCheck(rawEmail);
  return `${XPOSEDORNOT_ANALYTICS_BASE}?email=${encodeURIComponent(email)}`;
}

function normalizeExposedData(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .map((item) => String(item ?? "").trim())
      .filter(Boolean);
  }
  if (typeof raw === "string") {
    return raw
      .split(/[;,]/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

function normalizeVerified(raw: unknown): boolean | null {
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "string") {
    const lower = raw.trim().toLowerCase();
    if (lower === "yes" || lower === "true") return true;
    if (lower === "no" || lower === "false") return false;
  }
  return null;
}

function parseDetailRecord(raw: unknown): LeakBreachRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const name = String(
    rec.breach ?? rec.breach_id ?? rec.name ?? "",
  ).trim();
  if (!name) return null;

  const recordsRaw = Number(rec.xposed_records);
  const exposedRecords =
    Number.isFinite(recordsRaw) && recordsRaw > 0 ? Math.round(recordsRaw) : null;

  return {
    name,
    domain: String(rec.domain ?? "").trim(),
    breachedDate: String(rec.xposed_date ?? rec.breach_date ?? "").trim(),
    industry: String(rec.industry ?? "").trim(),
    exposedRecords,
    exposedData: normalizeExposedData(rec.xposed_data),
    passwordRisk: String(rec.password_risk ?? "").trim(),
    verified: normalizeVerified(rec.verified),
    description: String(rec.details ?? rec.description ?? "").trim(),
  };
}

function extractPasteCount(payload: Record<string, unknown>): number {
  const exposedPastes = payload.ExposedPastes as
    | Record<string, unknown>
    | undefined;
  if (exposedPastes && Array.isArray(exposedPastes.pastes_details)) {
    return exposedPastes.pastes_details.length;
  }
  const pastesSummary = payload.PastesSummary as
    | Record<string, unknown>
    | undefined;
  const cnt = Number(pastesSummary?.cnt ?? 0);
  return Number.isFinite(cnt) && cnt > 0 ? Math.round(cnt) : 0;
}

function parseRetryAfterSeconds(
  retryAfterHeader?: string | null,
  bodyObj?: Record<string, unknown>,
): number | undefined {
  const fromBody = Number(bodyObj?.retry_after);
  if (Number.isFinite(fromBody) && fromBody > 0) {
    return Math.ceil(fromBody);
  }
  const fromHeader = Number(retryAfterHeader);
  if (Number.isFinite(fromHeader) && fromHeader > 0) {
    return Math.ceil(fromHeader);
  }
  return undefined;
}

/**
 * Parses an HTTP response from XposedOrNot's breach-analytics (or check-email) endpoint.
 */
export function parseXposedOrNotResponse(params: {
  email: string;
  httpStatus: number;
  bodyText: string;
  retryAfterHeader?: string | null;
  checkedAt?: string;
}): EmailLeakCheckResult {
  const email = normalizeEmailForLeakCheck(params.email);
  const checkedAt = params.checkedAt ?? new Date().toISOString();

  let parsed: Record<string, unknown> | null = null;
  const trimmed = params.bodyText.trim();
  if (trimmed) {
    try {
      const obj = JSON.parse(trimmed) as unknown;
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        parsed = obj as Record<string, unknown>;
      }
    } catch {
      parsed = null;
    }
  }

  if (params.httpStatus === 404) {
    return {
      email,
      checkedAt,
      status: "clean",
      breachCount: 0,
      pasteCount: 0,
      breaches: [],
      providerName: "XposedOrNot",
      providerUrl: XPOSEDORNOT_PROVIDER_URL,
    };
  }

  if (params.httpStatus === 429) {
    return {
      email,
      checkedAt,
      status: "rate_limited",
      breachCount: 0,
      pasteCount: 0,
      breaches: [],
      retryAfterSeconds: parseRetryAfterSeconds(
        params.retryAfterHeader,
        parsed ?? undefined,
      ),
      errorMessage: "HTTP 429",
      providerName: "XposedOrNot",
      providerUrl: XPOSEDORNOT_PROVIDER_URL,
    };
  }

  if (params.httpStatus < 200 || params.httpStatus >= 300) {
    const apiErr = parsed?.Error ?? parsed?.error ?? parsed?.message;
    return {
      email,
      checkedAt,
      status: "error",
      breachCount: 0,
      pasteCount: 0,
      breaches: [],
      errorMessage: apiErr
        ? `HTTP ${params.httpStatus}: ${String(apiErr)}`
        : `HTTP ${params.httpStatus}`,
      providerName: "XposedOrNot",
      providerUrl: XPOSEDORNOT_PROVIDER_URL,
    };
  }

  if (!parsed) {
    return {
      email,
      checkedAt,
      status: "error",
      breachCount: 0,
      pasteCount: 0,
      breaches: [],
      errorMessage: "Invalid JSON response from XposedOrNot.",
      providerName: "XposedOrNot",
      providerUrl: XPOSEDORNOT_PROVIDER_URL,
    };
  }

  if (
    typeof parsed.Error === "string" &&
    /not\s*found/i.test(parsed.Error)
  ) {
    return {
      email,
      checkedAt,
      status: "clean",
      breachCount: 0,
      pasteCount: 0,
      breaches: [],
      providerName: "XposedOrNot",
      providerUrl: XPOSEDORNOT_PROVIDER_URL,
    };
  }

  const exposedObj = (parsed.ExposedBreaches ?? null) as
    | Record<string, unknown>
    | null;
  const rawDetails =
    exposedObj?.breaches_details ??
    exposedObj?.Breaches_Details ??
    parsed.breaches_details ??
    parsed.Breaches_Details;

  const breachMap = new Map<string, LeakBreachRecord>();
  if (Array.isArray(rawDetails)) {
    for (const item of rawDetails) {
      const rec = parseDetailRecord(item);
      if (!rec) continue;
      const key = rec.name.toLowerCase();
      if (!breachMap.has(key)) {
        breachMap.set(key, rec);
      }
    }
  }

  // Fallback if only BreachesSummary.site or check-email.breaches[][] is returned
  if (breachMap.size === 0) {
    const summaryObj = parsed.BreachesSummary as
      | Record<string, unknown>
      | undefined;
    if (typeof summaryObj?.site === "string" && summaryObj.site.trim()) {
      for (const siteName of summaryObj.site.split(/[;,]/)) {
        const cleanName = siteName.trim();
        if (!cleanName || cleanName.toLowerCase() === "none") continue;
        const key = cleanName.toLowerCase();
        if (!breachMap.has(key)) {
          breachMap.set(key, {
            name: cleanName,
            domain: "",
            breachedDate: "",
            industry: "",
            exposedRecords: null,
            exposedData: [],
            passwordRisk: "",
            verified: null,
            description: "",
          });
        }
      }
    } else if (Array.isArray(parsed.breaches)) {
      const flatNames = parsed.breaches.flat();
      for (const entry of flatNames) {
        const cleanName = String(entry ?? "").trim();
        if (!cleanName) continue;
        const key = cleanName.toLowerCase();
        if (!breachMap.has(key)) {
          breachMap.set(key, {
            name: cleanName,
            domain: "",
            breachedDate: "",
            industry: "",
            exposedRecords: null,
            exposedData: [],
            passwordRisk: "",
            verified: null,
            description: "",
          });
        }
      }
    }
  }

  const breaches = Array.from(breachMap.values()).sort((a, b) => {
    const dateCmp = b.breachedDate.localeCompare(a.breachedDate);
    return dateCmp !== 0 ? dateCmp : a.name.localeCompare(b.name);
  });
  const pasteCount = extractPasteCount(parsed);

  if (breaches.length === 0 && pasteCount === 0) {
    return {
      email,
      checkedAt,
      status: "clean",
      breachCount: 0,
      pasteCount: 0,
      breaches: [],
      providerName: "XposedOrNot",
      providerUrl: XPOSEDORNOT_PROVIDER_URL,
    };
  }

  return {
    email,
    checkedAt,
    status: "exposed",
    breachCount: breaches.length,
    pasteCount,
    breaches,
    providerName: "XposedOrNot",
    providerUrl: XPOSEDORNOT_PROVIDER_URL,
  };
}

/**
 * Checks an email address against XposedOrNot using a platform-supplied HTTP fetcher.
 */
export async function checkEmailLeaksWithFetcher(
  rawEmail: string,
  fetchHttp: (url: string) => Promise<RawHttpLeakResponse>,
): Promise<EmailLeakCheckResult> {
  const email = normalizeEmailForLeakCheck(rawEmail);
  const url = buildXposedOrNotUrl(email);
  try {
    const resp = await fetchHttp(url);
    return parseXposedOrNotResponse({
      email,
      httpStatus: resp.status,
      bodyText: resp.body,
      retryAfterHeader: resp.retryAfter ?? null,
    });
  } catch (err) {
    return {
      email,
      checkedAt: new Date().toISOString(),
      status: "error",
      breachCount: 0,
      pasteCount: 0,
      breaches: [],
      errorMessage: err instanceof Error ? err.message : String(err),
      providerName: "XposedOrNot",
      providerUrl: XPOSEDORNOT_PROVIDER_URL,
    };
  }
}
