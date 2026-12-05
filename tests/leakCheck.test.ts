import { describe, expect, it } from "vitest";
import {
  buildXposedOrNotUrl,
  checkEmailLeaksWithFetcher,
  normalizeEmailForLeakCheck,
  parseXposedOrNotResponse,
} from "../src/shared/leakCheck.js";

describe("leakCheck (XposedOrNot free email breach verification)", () => {
  it("normalizes valid emails and rejects invalid ones", () => {
    expect(normalizeEmailForLeakCheck("  User@Example.COM ")).toBe(
      "user@example.com",
    );
    expect(buildXposedOrNotUrl("User+tag@Example.com")).toBe(
      "https://api.xposedornot.com/v1/breach-analytics?email=user%2Btag%40example.com",
    );
    expect(() => normalizeEmailForLeakCheck("")).toThrow();
    expect(() => normalizeEmailForLeakCheck("not-an-email")).toThrow();
  });

  it("treats HTTP 404 and Not found JSON payloads as clean", () => {
    const res404 = parseXposedOrNotResponse({
      email: "safe@example.com",
      httpStatus: 404,
      bodyText: "",
      checkedAt: "2026-11-29T00:00:00.000Z",
    });
    expect(res404.status).toBe("clean");
    expect(res404.breachCount).toBe(0);

    const resNotFound = parseXposedOrNotResponse({
      email: "safe@example.com",
      httpStatus: 200,
      bodyText: JSON.stringify({ Error: "Not found", email: null }),
      checkedAt: "2026-11-29T00:00:00.000Z",
    });
    expect(resNotFound.status).toBe("clean");
    expect(resNotFound.breaches).toEqual([]);
  });

  it("parses ExposedBreaches details, normalizes xposed_data, and sorts newest first", () => {
    const payload = {
      ExposedBreaches: {
        breaches_details: [
          {
            breach: "OlderSite",
            domain: "older.example",
            xposed_date: "2019",
            industry: "Retail",
            xposed_records: 50000,
            xposed_data: "Email addresses;Passwords",
            password_risk: "easytocrack",
            verified: "Yes",
            details: "Retail database exposed.",
          },
          {
            breach_id: "NewerApp",
            domain: "newer.example",
            xposed_date: "2024-05-15",
            industry: "Technology",
            xposed_records: 1200000,
            xposed_data: ["Email Addresses", "Usernames"],
            password_risk: "hardtocrack",
            verified: true,
            details: "User table leaked.",
          },
        ],
      },
      PastesSummary: { cnt: 2 },
    };

    const res = parseXposedOrNotResponse({
      email: "pwned@example.com",
      httpStatus: 200,
      bodyText: JSON.stringify(payload),
      checkedAt: "2026-11-29T00:00:00.000Z",
    });

    expect(res.status).toBe("exposed");
    expect(res.breachCount).toBe(2);
    expect(res.pasteCount).toBe(2);
    expect(res.breaches.map((b) => b.name)).toEqual(["NewerApp", "OlderSite"]);
    expect(res.breaches[0].exposedData).toEqual(["Email Addresses", "Usernames"]);
    expect(res.breaches[1].exposedData).toEqual([
      "Email addresses",
      "Passwords",
    ]);
    expect(res.breaches[1].verified).toBe(true);
    expect(res.providerName).toBe("XposedOrNot");
  });

  it("falls back to BreachesSummary or check-email breaches[][] format", () => {
    const summaryRes = parseXposedOrNotResponse({
      email: "a@example.com",
      httpStatus: 200,
      bodyText: JSON.stringify({ BreachesSummary: { site: "Adobe;Dropbox" } }),
    });
    expect(summaryRes.status).toBe("exposed");
    expect(summaryRes.breaches.map((b) => b.name)).toEqual([
      "Adobe",
      "Dropbox",
    ]);

    const simpleRes = parseXposedOrNotResponse({
      email: "a@example.com",
      httpStatus: 200,
      bodyText: JSON.stringify({
        breaches: [["LinkedIn", "Canva"]],
        status: "success",
      }),
    });
    expect(simpleRes.status).toBe("exposed");
    expect(simpleRes.breaches.map((b) => b.name)).toEqual([
      "Canva",
      "LinkedIn",
    ]);
  });

  it("handles HTTP 429 rate limits and network errors cleanly", async () => {
    const rateRes = await checkEmailLeaksWithFetcher("u@example.com", async () => ({
      status: 429,
      body: JSON.stringify({ retry_after: 18 }),
      retryAfter: "20",
    }));
    expect(rateRes.status).toBe("rate_limited");
    expect(rateRes.retryAfterSeconds).toBe(18);

    const netRes = await checkEmailLeaksWithFetcher("u@example.com", async () => {
      throw new Error("network timeout");
    });
    expect(netRes.status).toBe("error");
    expect(netRes.errorMessage).toContain("network timeout");
  });
});
