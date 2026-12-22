import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Triager } from "../../src/ai/types.js";
import { addMember, auth, makeApp, signup, type TestCtx } from "../helpers.js";

/** Stand-in for Claude so tests are deterministic and offline. */
const fakeClaude: Triager & { calls: number } = {
  source: "claude",
  calls: 0,
  async triage(input) {
    this.calls++;
    return {
      category: input.subject.includes("refund") ? "billing" : "other",
      priority: "high",
      sentiment: "negative",
      summary: `Customer asks: ${input.subject}`,
      suggested_reply: "Thanks, looking into it.",
    };
  },
};

let ctx: TestCtx;
let owner: Awaited<ReturnType<typeof signup>>;
let agent: { accessToken: string; id: string };

beforeAll(async () => {
  ctx = await makeApp({ triager: fakeClaude });
  owner = await signup(ctx.app, { orgName: "Anatolia Shop" });
  agent = await addMember(ctx, owner.accessToken, "agent", `agent-${Date.now()}@anatolia.test`);
});
afterAll(async () => {
  await ctx.app.close();
});

async function createTicket(token: string, subject = "Please refund my order", contactEmail = "ayse@customer.test") {
  const res = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/tickets",
    headers: auth(token),
    payload: { subject, body: "I was charged twice for order 1234. Call me on +90 532 123 45 67.", contactEmail, contactName: "Ayşe" },
  });
  expect(res.statusCode).toBe(201);
  return res.json() as { id: string; number: number };
}

describe("ticket lifecycle", () => {
  it("creates, triages, replies by email and lists tickets", async () => {
    const t = await createTicket(agent.accessToken);
    expect(t.number).toBeGreaterThan(0);
    await ctx.app.deps.triage.drain();

    const got = await ctx.app.inject({ method: "GET", url: `/api/v1/tickets/${t.id}`, headers: auth(agent.accessToken) });
    expect(got.statusCode).toBe(200);
    const body = got.json();
    expect(body).toMatchObject({ category: "billing", priority: "high", ai: { source: "claude", sentiment: "negative" } });
    expect(body.messages).toHaveLength(1);

    await ctx.app.deps.flushOutbox();
    const ack = ctx.email.last("ayse@customer.test")!;
    expect(ack.subject).toBe(`[#${t.number}] We received your request: Please refund my order`);
    expect(ack.headers?.["Reply-To"]).toBe(`${owner.slug}@inbound.relaydesk.local`);

    const reply = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/tickets/${t.id}/messages`,
      headers: auth(agent.accessToken),
      payload: { body: "Hi Ayşe, <b>refund</b> issued." },
    });
    expect(reply.statusCode).toBe(201);
    const note = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/tickets/${t.id}/messages`,
      headers: auth(agent.accessToken),
      payload: { body: "internal: checked Stripe", internal: true },
    });
    expect(note.statusCode).toBe(201);

    ctx.email.clear();
    await ctx.app.deps.flushOutbox();
    // Only the public reply is emailed, and user content is HTML-escaped.
    expect(ctx.email.sent).toHaveLength(1);
    expect(ctx.email.sent[0]!.subject).toBe(`Re: [#${t.number}] Please refund my order`);
    expect(ctx.email.sent[0]!.html).toContain("&lt;b&gt;refund&lt;/b&gt;");

    const after = (await ctx.app.inject({ method: "GET", url: `/api/v1/tickets/${t.id}`, headers: auth(agent.accessToken) })).json();
    expect(after.status).toBe("pending");
    expect(after.assigneeId).toBe(agent.id);

    const list = await ctx.app.inject({ method: "GET", url: "/api/v1/tickets?status=pending&q=refund", headers: auth(agent.accessToken) });
    expect(list.json().meta.total).toBeGreaterThanOrEqual(1);
    const mine = await ctx.app.inject({ method: "GET", url: "/api/v1/tickets?assignee=me", headers: auth(agent.accessToken) });
    expect(mine.json().data.every((x: { assigneeId: string }) => x.assigneeId === agent.id)).toBe(true);
  });

  it("falls back to the offline classifier when the AI provider fails", async () => {
    const failing: Triager = { source: "claude", triage: async () => { throw new Error("provider down"); } };
    const c2 = await makeApp({ triager: failing });
    const o = await signup(c2.app);
    const t = (
      await c2.app.inject({ method: "POST", url: "/api/v1/tickets", headers: auth(o.accessToken), payload: { subject: "Site is down", body: "Production outage, all users get error 500", contactEmail: "c@x.test" } })
    ).json();
    await c2.app.deps.triage.drain();
    const got = (await c2.app.inject({ method: "GET", url: `/api/v1/tickets/${t.id}`, headers: auth(o.accessToken) })).json();
    expect(got.ai.source).toBe("heuristic");
    expect(got.priority).toBe("urgent");
    expect(got.category).toBe("bug");
    await c2.app.close();
  });

  it("assigns tickets and notifies the assignee by email", async () => {
    const t = await createTicket(owner.accessToken, "Where is my invoice?");
    ctx.email.clear();
    const res = await ctx.app.inject({ method: "PATCH", url: `/api/v1/tickets/${t.id}`, headers: auth(owner.accessToken), payload: { assigneeId: agent.id, status: "open" } });
    expect(res.statusCode).toBe(200);
    await ctx.app.deps.flushOutbox();
    expect(ctx.email.sent.some((m) => m.subject === `Ticket #${t.number} was assigned to you`)).toBe(true);
  });

  it("validates input", async () => {
    const res = await ctx.app.inject({ method: "POST", url: "/api/v1/tickets", headers: auth(agent.accessToken), payload: { subject: "", body: "x", contactEmail: "not-an-email" } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("validation_error");
    const bad = await ctx.app.inject({ method: "GET", url: "/api/v1/tickets/not-a-uuid", headers: auth(agent.accessToken) });
    expect(bad.statusCode).toBe(400);
  });
});

describe("role-based access control", () => {
  it("agents cannot invite users, read the audit log or delete tickets", async () => {
    const t = await createTicket(agent.accessToken);
    const inv = await ctx.app.inject({ method: "POST", url: "/api/v1/users/invite", headers: auth(agent.accessToken), payload: { email: "z@z.test" } });
    expect(inv.statusCode).toBe(403);
    expect((await ctx.app.inject({ method: "GET", url: "/api/v1/audit", headers: auth(agent.accessToken) })).statusCode).toBe(403);
    expect((await ctx.app.inject({ method: "DELETE", url: `/api/v1/tickets/${t.id}`, headers: auth(agent.accessToken) })).statusCode).toBe(403);
    expect((await ctx.app.inject({ method: "DELETE", url: `/api/v1/tickets/${t.id}`, headers: auth(owner.accessToken) })).statusCode).toBe(204);
  });

  it("only the owner can create admins; deactivation takes effect immediately", async () => {
    const admin = await addMember(ctx, owner.accessToken, "admin", `admin-${Date.now()}@anatolia.test`);
    const adminInvitesAdmin = await ctx.app.inject({ method: "POST", url: "/api/v1/users/invite", headers: auth(admin.accessToken), payload: { email: "a2@z.test", role: "admin" } });
    expect(adminInvitesAdmin.statusCode).toBe(403);

    const temp = await addMember(ctx, admin.accessToken, "agent", `temp-${Date.now()}@anatolia.test`);
    expect((await ctx.app.inject({ method: "GET", url: "/api/v1/me", headers: auth(temp.accessToken) })).statusCode).toBe(200);
    const off = await ctx.app.inject({ method: "PATCH", url: `/api/v1/users/${temp.id}`, headers: auth(admin.accessToken), payload: { isActive: false } });
    expect(off.statusCode).toBe(200);
    // Same, still-unexpired access token is now rejected.
    expect((await ctx.app.inject({ method: "GET", url: "/api/v1/me", headers: auth(temp.accessToken) })).statusCode).toBe(401);
  });
});

describe("multi-tenant isolation", () => {
  it("never exposes another organisation's tickets", async () => {
    const t = await createTicket(owner.accessToken);
    const other = await signup(ctx.app, { orgName: "Rival Inc" });
    for (const req of [
      { method: "GET" as const, url: `/api/v1/tickets/${t.id}` },
      { method: "PATCH" as const, url: `/api/v1/tickets/${t.id}`, payload: { status: "closed" } },
      { method: "POST" as const, url: `/api/v1/tickets/${t.id}/messages`, payload: { body: "hi" } },
    ]) {
      const res = await ctx.app.inject({ ...req, headers: auth(other.accessToken) });
      expect(res.statusCode).toBe(404);
    }
    const list = await ctx.app.inject({ method: "GET", url: "/api/v1/tickets", headers: auth(other.accessToken) });
    expect(list.json().meta.total).toBe(0);
    const assign = await ctx.app.inject({ method: "PATCH", url: `/api/v1/tickets/${t.id}`, headers: auth(owner.accessToken), payload: { assigneeId: (await ctx.app.inject({ method: "GET", url: "/api/v1/me", headers: auth(other.accessToken) })).json().id } });
    expect(assign.statusCode).toBe(400);
  });
});
