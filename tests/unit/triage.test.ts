import { describe, expect, it } from "vitest";
import { ClaudeTriager } from "../../src/ai/claude.js";
import { HeuristicTriager } from "../../src/ai/heuristic.js";
import { redactPII } from "../../src/ai/redact.js";

const h = new HeuristicTriager();
const t = (subject: string, body: string) => h.triage({ subject, body, orgName: "Acme" });

describe("HeuristicTriager", () => {
  it.each([
    ["Refund please", "I was charged twice", "billing", "high"],
    ["App crashes", "The app crashes when I open settings", "bug", "normal"],
    ["Everything is down", "Production outage for all users!", "bug", "urgent"],
    ["Locked out", "I can't log in to my account", "account", "high"],
    ["Idea", "It would be nice to have dark mode", "feature_request", "low"],
    ["Question", "How do I export my data?", "how_to", "low"],
    ["Hello", "Just saying hi", "other", "normal"],
    ["Fatura hatası", "Ödeme yaptım ama fatura gelmedi", "billing", "normal"],
  ])("%s → %s/%s", async (subject, body, category, priority) => {
    const r = await t(subject, body);
    expect(r.category).toBe(category);
    expect(r.priority).toBe(priority);
    expect(r.suggested_reply.length).toBeGreaterThan(10);
  });

  it("detects sentiment", async () => {
    expect((await t("Bad", "This is unacceptable, worst service ever")).sentiment).toBe("angry");
    expect((await t("Hi", "Thanks, love the product")).sentiment).toBe("positive");
  });
});

describe("redactPII", () => {
  it("removes emails, phone numbers, card numbers and IBANs", () => {
    const out = redactPII("Mail ali.veli@example.com, call +90 532 123 45 67, card 4111 1111 1111 1111, IBAN TR33 0006 1005 1978 6457 8413 26");
    expect(out).not.toMatch(/example\.com|532|4111|TR33/);
    expect(out).toContain("[email]");
    expect(out).toContain("[card-number]");
    expect(out).toContain("[iban]");
  });
  it("keeps ordinary text intact", () => {
    expect(redactPII("Order 1234 arrived late on Friday")).toBe("Order 1234 arrived late on Friday");
  });
});

describe("ClaudeTriager", () => {
  function fakeClient(response: unknown) {
    const calls: Array<Record<string, unknown>> = [];
    return {
      calls,
      client: { messages: { parse: async (req: Record<string, unknown>) => (calls.push(req), response) } },
    };
  }
  const parsed = { category: "billing", priority: "high", sentiment: "negative", summary: "s", suggested_reply: "r" };

  it("sends redacted ticket text with a structured-output schema and returns the parsed result", async () => {
    const f = fakeClient({ stop_reason: "end_turn", parsed_output: parsed });
    const triager = new ClaudeTriager("k", "claude-opus-5-6", true, f.client as never);
    const r = await triager.triage({ subject: "Refund", body: "email me at a@b.com", orgName: "Acme" });
    expect(r).toEqual(parsed);
    const req = f.calls[0]!;
    expect(req.model).toBe("claude-opus-5-6");
    expect(JSON.stringify(req.messages)).not.toContain("a@b.com");
    expect((req.output_config as { format: unknown }).format).toBeTruthy();
    expect(String(req.system)).toMatch(/untrusted/);
  });

  it("throws on refusals or truncated output so the caller can fall back", async () => {
    for (const resp of [{ stop_reason: "refusal", parsed_output: null }, { stop_reason: "max_tokens", parsed_output: null }]) {
      const triager = new ClaudeTriager("k", "m", false, fakeClient(resp).client as never);
      await expect(triager.triage({ subject: "x", body: "y", orgName: "z" })).rejects.toThrow(/no usable output/);
    }
  });
});
