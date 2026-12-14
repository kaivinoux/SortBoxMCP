import type { EmailMessageDetail } from "./types.js";

const TRANSPARENT_PIXEL_DATA_URI =
  "data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=";

const DANGEROUS_WITH_CONTENT_RE =
  /<(script|iframe|frame|frameset|object|embed|applet|base|noscript|svg|audio|video)\b[\s\S]*?<\/\1\s*>/gi;

const DANGEROUS_SELF_CLOSING_RE =
  /<(script|iframe|frame|frameset|object|embed|applet|base|meta|link|input|button|select|textarea|source|track)\b[^>]*\/?>/gi;

const UNWRAP_TAGS_RE = /<\/?(?:form|html|head|body)\b[^>]*>/gi;

const EXTERNAL_CSS_URL_RE =
  /url\(\s*(['"]?)\s*((?:https?:)?\/\/[^)'"\s]+)\s*\1\s*\)/gi;

const CSS_DANGEROUS_IMPORT_RE = /@import\b[^;]*(?:;|$)/gi;

export interface SanitizedEmailHtml {
  documentHtml: string;
  hasExternalImages: boolean;
}

export function isExternalResourceUrl(raw: string): boolean {
  const clean = raw.trim().toLowerCase();
  return (
    clean.startsWith("https://") ||
    clean.startsWith("http://") ||
    clean.startsWith("//")
  );
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeHref(raw: string): string | null {
  const clean = raw.replace(/[\u0000-\u0020]+/g, "").trim();
  if (!clean) return null;
  if (clean.startsWith("#")) return clean;
  try {
    const parsed = new URL(clean);
    if (
      parsed.protocol === "https:" ||
      parsed.protocol === "http:" ||
      parsed.protocol === "mailto:"
    ) {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function detectExternalImagesInHtml(rawHtml: string): boolean {
  if (!rawHtml) return false;
  if (
    /\b(?:src|poster|background)\s*=\s*(?:"(?:https?:)?\/\/[^"]+"|'(?:https?:)?\/\/[^']+'|(?:https?:)?\/\/[^\s>]+)/i.test(
      rawHtml,
    )
  ) {
    return true;
  }
  if (/\bsrcset\s*=/i.test(rawHtml) && /(?:https?:)?\/\//i.test(rawHtml)) {
    return true;
  }
  if (EXTERNAL_CSS_URL_RE.test(rawHtml)) {
    EXTERNAL_CSS_URL_RE.lastIndex = 0;
    return true;
  }
  EXTERNAL_CSS_URL_RE.lastIndex = 0;
  return false;
}

function sanitizeStyleBlock(
  styleBody: string,
  allowExternalImages: boolean,
  onExternalDetected: () => void,
): string {
  let cleaned = styleBody
    .replace(CSS_DANGEROUS_IMPORT_RE, "")
    .replace(/expression\s*\([^)]*\)/gi, "")
    .replace(/behavior\s*:[^;]+;?/gi, "")
    .replace(/-moz-binding\s*:[^;]+;?/gi, "")
    .replace(/javascript\s*:/gi, "");

  cleaned = cleaned.replace(
    EXTERNAL_CSS_URL_RE,
    (full, quote: string, url: string) => {
      if (isExternalResourceUrl(url)) {
        onExternalDetected();
        if (!allowExternalImages) {
          return `url(${quote || '"'}${TRANSPARENT_PIXEL_DATA_URI}${quote || '"'})`;
        }
      }
      return full;
    },
  );
  return cleaned;
}

function sanitizeTagAttributes(
  tagName: string,
  attrsRaw: string,
  allowExternalImages: boolean,
  onExternalDetected: () => void,
): string {
  const attrRe =
    /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

  const kept: string[] = [];
  let sawTarget = false;
  let sawRel = false;

  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(attrsRaw)) !== null) {
    const name = m[1].toLowerCase();
    const val = (m[2] ?? m[3] ?? m[4] ?? "").trim();

    if (
      name.startsWith("on") ||
      name === "formaction" ||
      name === "srcdoc" ||
      name === "xmlns"
    ) {
      continue;
    }

    if (name === "style") {
      const safeCss = sanitizeStyleBlock(
        val,
        allowExternalImages,
        onExternalDetected,
      );
      if (safeCss.trim()) {
        kept.push(`style="${escapeHtml(safeCss)}"`);
      }
      continue;
    }

    if (name === "href") {
      if (tagName === "a" || tagName === "area") {
        const safeUrl = sanitizeHref(val);
        if (safeUrl) {
          kept.push(`href="${escapeHtml(safeUrl)}"`);
        }
      }
      continue;
    }

    if (name === "target" && tagName === "a") {
      sawTarget = true;
      kept.push('target="_blank"');
      continue;
    }

    if (name === "rel" && tagName === "a") {
      sawRel = true;
      kept.push('rel="noopener noreferrer"');
      continue;
    }

    if (name === "src" || name === "poster" || name === "background") {
      if (val.toLowerCase().startsWith("data:image/")) {
        kept.push(`${name}="${escapeHtml(val)}"`);
        continue;
      }
      if (isExternalResourceUrl(val)) {
        onExternalDetected();
        if (allowExternalImages) {
          const normalized = val.startsWith("//") ? `https:${val}` : val;
          kept.push(`${name}="${escapeHtml(normalized)}"`);
        } else if (name === "src") {
          kept.push(`src="${TRANSPARENT_PIXEL_DATA_URI}"`);
        }
      }
      continue;
    }

    if (name === "srcset") {
      if (/(?:https?:)?\/\//i.test(val)) {
        onExternalDetected();
        if (!allowExternalImages) {
          continue;
        }
      }
      kept.push(`srcset="${escapeHtml(val)}"`);
      continue;
    }

    if (/javascript:|vbscript:|data\s*:\s*text\/html/i.test(val)) {
      continue;
    }

    kept.push(val ? `${name}="${escapeHtml(val)}"` : name);
  }

  if (tagName === "a") {
    if (!sawTarget) kept.push('target="_blank"');
    if (!sawRel) kept.push('rel="noopener noreferrer"');
  }

  return kept.length ? ` ${kept.join(" ")}` : "";
}

export function sanitizeEmailHtml(
  rawHtml: string,
  allowExternalImages = false,
): SanitizedEmailHtml {
  let hasExternalImages = false;
  const markExternal = () => {
    hasExternalImages = true;
  };

  let html = String(rawHtml || "");
  // 1. Drop executable or dangerous embedded containers
  html = html.replace(DANGEROUS_WITH_CONTENT_RE, "");
  html = html.replace(DANGEROUS_SELF_CLOSING_RE, "");
  html = html.replace(UNWRAP_TAGS_RE, "");

  // 2. Sanitize <style> blocks
  html = html.replace(
    /<style\b[^>]*>([\s\S]*?)<\/style>/gi,
    (_full, cssBody: string) => {
      const safe = sanitizeStyleBlock(cssBody, allowExternalImages, markExternal);
      return safe.trim() ? `<style>${safe}</style>` : "";
    },
  );

  // 3. Sanitize attributes across remaining HTML tags
  html = html.replace(
    /<([a-zA-Z][a-zA-Z0-9-]*)\b([^>]*?)(\/?)>/g,
    (full, tag: string, attrs: string, selfClose: string) => {
      const lowerTag = tag.toLowerCase();
      if (lowerTag === "style") return full;
      const safeAttrs = sanitizeTagAttributes(
        lowerTag,
        attrs,
        allowExternalImages,
        markExternal,
      );
      return `<${lowerTag}${safeAttrs}${selfClose ? " /" : ""}>`;
    },
  );

  const csp = allowExternalImages
    ? "default-src 'none'; img-src data: https: http:; style-src 'unsafe-inline'; font-src data: https: http:;"
    : "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:;";

  const documentHtml = [
    "<!DOCTYPE html>",
    "<html>",
    "<head>",
    '<meta charset="utf-8" />',
    `<meta http-equiv="Content-Security-Policy" content="${csp}" />`,
    `<style>
      html, body {
        margin: 0;
        padding: 12px 14px;
        background: #ffffff;
        color: #0f172a;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 14px;
        line-height: 1.5;
        word-break: break-word;
        overflow-x: auto;
      }
      img { max-width: 100%; height: auto; }
      table { max-width: 100%; }
      pre, code { white-space: pre-wrap; max-width: 100%; }
      a { color: #0284c7; }
    </style>`,
    "</head>",
    `<body>${html}</body>`,
    "</html>",
  ].join("\n");

  return { documentHtml, hasExternalImages };
}

export function buildReplySubject(subject: string): string {
  const clean = subject.trim();
  if (!clean) return "Re: ";
  return /^re\s*:/i.test(clean) ? clean : `Re: ${clean}`;
}

export function buildForwardSubject(subject: string): string {
  const clean = subject.trim();
  if (!clean) return "Fwd: ";
  return /^(?:fwd|fw|tr)\s*:/i.test(clean) ? clean : `Fwd: ${clean}`;
}

export function buildQuotedMessageText(
  detail: Pick<
    EmailMessageDetail,
    "fromRaw" | "toRaw" | "subject" | "dateIso" | "textBody" | "htmlBody"
  >,
  mode: "reply" | "forward",
): string {
  const plainFallback = detail.textBody?.trim()
    ? detail.textBody.trim()
    : stripHtmlToText(detail.htmlBody || "");
  const headerLine = `${detail.dateIso || ""} — ${detail.fromRaw}`;

  if (mode === "forward") {
    return [
      "",
      "",
      "---------- Message transféré ----------",
      `De : ${detail.fromRaw}`,
      `Date : ${detail.dateIso}`,
      `Objet : ${detail.subject}`,
      `À : ${detail.toRaw}`,
      "",
      plainFallback,
    ].join("\n");
  }

  const quotedLines = plainFallback
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join("\n");

  return `\n\n--- ${headerLine} ---\n${quotedLines}`;
}

export function stripHtmlToText(rawHtml: string): string {
  return String(rawHtml || "")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
