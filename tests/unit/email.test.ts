import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../src/db/client.js";
import { emailOutbox } from "../../src/db/schema.js";
import { enqueueEmail, processOutbox } from "../../src/email/outbox.js";
import { MemoryEmailProvider, ResendEmailProvider, type EmailProvider } from "../../src/email/providers.js";
import { agentReplyTemplate, escapeHtml, passwordResetTemplate } from "../../src/email/templates.js";

describe("templates", () => {
  it("escapes user-controlled content", () => {
    expect(escapeHtml(`<script>alert("x")</script>&'`)).toBe("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&amp;&#39;");
    const e = agentReplyTemplate({ orgName: "A&B", agentName: "<img src=x>", number: 7, subject: "s", body: "line1\nline2\n\n<b>p2</b>" });
    expect(e.html).not.toContain("<img src=x>");
    expect(e.html).toContain("A&amp;B");
    expect(e.html).toContain("line1<br>line2");
    expect(e.text).toContain("[#7]");
  });
  it("always provides a plain-text part", () => {
    const e = passwordResetTemplate({ name: "Ali", link: "https://app/x?token=abc" });
    expect(e.text).toContain("https://app/x?token=abc");
    expect(e.html).toContain("https://app/x?token=abc");
  });
});

describe("outbox", () => {
  let database: Database;
  beforeAll(async () => {
    database = createDatabase("pglite://memory");
    await database.migrate();
  });
  afterAll(async () => {
    await database.close();
  });

  it("delivers queued email and records the provider id", async () => {
    const mem = new MemoryEmailProvider();
    await enqueueEmail(database.db, { orgId: null, to: "a@x.test", template: "t", email: { subject: "S", html: "<p>h</p>", text: "h" } });
    expect(await processOutbox(database.db, mem, "from@x.test")).toEqual({ sent: 1, failed: 0 });
    expect(mem.sent[0]).toMatchObject({ from: "from@x.test", to: "a@x.test", subject: "S" });
    expect(await processOutbox(database.db, mem, "from@x.test")).toEqual({ sent: 0, failed: 0 });
  });

  it("retries with backoff and gives up after 5 attempts", async () => {
    await database.db.delete(emailOutbox);
    const broken: EmailProvider = { name: "broken", send: async () => { throw new Error("smtp down"); } };
    await enqueueEmail(database.db, { orgId: null, to: "b@x.test", template: "t", email: { subject: "S", html: "h", text: "h" } });
    for (let i = 0; i < 5; i++) {
      expect((await processOutbox(database.db, broken, "f@x.test")).failed).toBe(1);
      // Make the row due again instead of waiting for the backoff.
      await database.db.update(emailOutbox).set({ nextAttemptAt: new Date(0) });
    }
    const [row] = await database.db.select().from(emailOutbox);
    expect(row).toMatchObject({ status: "failed", attempts: 5, lastError: "smtp down" });
  });
});

describe("ResendEmailProvider", () => {
  it("calls the Resend API with a bearer key and surfaces errors", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const ok = new ResendEmailProvider("re_test", (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ id: "re-123" }), { status: 200 });
    }) as never);
    const r = await ok.send({ from: "f@x", to: "t@x", subject: "s", html: "h", text: "t" });
    expect(r.id).toBe("re-123");
    expect(calls[0]!.url).toBe("https://api.resend.com/emails");
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe("Bearer re_test");
    expect(JSON.parse(String(calls[0]!.init.body)).to).toEqual(["t@x"]);

    const bad = new ResendEmailProvider("re_test", (async () => new Response("invalid from", { status: 422 })) as never);
    await expect(bad.send({ from: "f", to: "t", subject: "s", html: "h", text: "t" })).rejects.toThrow(/422/);
  });
});
