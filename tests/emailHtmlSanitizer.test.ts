import { describe, expect, it } from "vitest";
import {
  buildForwardSubject,
  buildQuotedMessageText,
  buildReplySubject,
  detectExternalImagesInHtml,
  sanitizeEmailHtml,
  stripHtmlToText,
} from "../src/shared/emailHtmlSanitizer.js";

describe("emailHtmlSanitizer", () => {
  it("strips scripts, event handlers, javascript URLs and blocks external images by default", () => {
    const raw = `
      <div>
        <script>alert("xss")</script>
        <p onclick="steal()">Hello</p>
        <a href="javascript:alert(1)">Bad link</a>
        <a href="https://example.com/ok">Good link</a>
        <img src="https://tracker.example.com/pixel.png" alt="px" />
        <img src="data:image/png;base64,AAAA" alt="inline" />
      </div>
    `;

    expect(detectExternalImagesInHtml(raw)).toBe(true);

    const blocked = sanitizeEmailHtml(raw, false);
    expect(blocked.hasExternalImages).toBe(true);
    expect(blocked.documentHtml).toContain("img-src data:;");
    expect(blocked.documentHtml).not.toContain("<script");
    expect(blocked.documentHtml).not.toContain("onclick=");
    expect(blocked.documentHtml).not.toContain("javascript:");
    expect(blocked.documentHtml).not.toContain("https://tracker.example.com/pixel.png");
    expect(blocked.documentHtml).toContain('href="https://example.com/ok"');
    expect(blocked.documentHtml).toContain("data:image/png;base64,AAAA");
  });

  it("allows external images when explicitly requested by user", () => {
    const raw = `<img src="https://cdn.example.com/logo.png" />`;
    const allowed = sanitizeEmailHtml(raw, true);
    expect(allowed.hasExternalImages).toBe(true);
    expect(allowed.documentHtml).toContain("img-src data: https: http:;");
    expect(allowed.documentHtml).toContain('src="https://cdn.example.com/logo.png"');
  });

  it("blocks external CSS background URLs when images are blocked", () => {
    const raw = `<style>.hero { background-image: url("https://tracker.example.com/bg.jpg"); @import url("https://evil.test/x.css"); }</style><p>Hi</p>`;
    const blocked = sanitizeEmailHtml(raw, false);
    expect(blocked.hasExternalImages).toBe(true);
    expect(blocked.documentHtml).not.toContain("@import");
    expect(blocked.documentHtml).not.toContain("tracker.example.com");
  });

  it("formats reply/forward subjects and quotes cleanly", () => {
    expect(buildReplySubject("Facture #12")).toBe("Re: Facture #12");
    expect(buildReplySubject("Re: Facture #12")).toBe("Re: Facture #12");
    expect(buildForwardSubject("Facture #12")).toBe("Fwd: Facture #12");
    expect(buildForwardSubject("Fwd: Facture #12")).toBe("Fwd: Facture #12");

    const quoted = buildQuotedMessageText(
      {
        fromRaw: "Alice <alice@example.com>",
        toRaw: "me@example.com",
        subject: "Test",
        dateIso: "2026-12-14T10:00:00Z",
        textBody: "Line 1\nLine 2",
        htmlBody: "",
      },
      "reply",
    );
    expect(quoted).toContain("> Line 1");
    expect(quoted).toContain("> Line 2");
    expect(stripHtmlToText("<p>Hello<br>World</p>")).toBe("Hello\nWorld");
  });
});
