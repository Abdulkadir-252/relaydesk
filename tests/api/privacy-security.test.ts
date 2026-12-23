import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tickets } from "../../src/db/schema.js";
import { runRetention } from "../../src/jobs/retention.js";
import { PASSWORD, addMember, auth, makeApp, signup, type TestCtx } from "../helpers.js";

let ctx: TestCtx;
let owner: Awaited<ReturnType<typeof signup>>;

beforeAll(async () => {
  ctx = await makeApp();
  owner = await signup(ctx.app, { orgName: "Privacy First" });
});
afterAll(async () => {
  await ctx.app.close();
});

describe("GDPR / KVKK data-subject rights", () => {
  it("exports and then erases a customer's personal data", async () => {
    const h = auth(owner.accessToken);
    for (const subject of ["Order 1", "Order 2"]) {
      await ctx.app.inject({ method: "POST", url: "/api/v1/tickets", headers: h, payload: { subject, body: "My address is Atatürk Cd. 5", contactEmail: "zeynep@customer.test", contactName: "Zeynep" } });
    }
    const exp = await ctx.app.inject({ method: "POST", url: "/api/v1/privacy/contacts/export", headers: h, payload: { email: "Zeynep@customer.test" } });
    expect(exp.statusCode).toBe(200);
    expect(exp.json().tickets).toHaveLength(2);
    expect(exp.json().contact.name).toBe("Zeynep");

    const erase = await ctx.app.inject({ method: "POST", url: "/api/v1/privacy/contacts/erase", headers: h, payload: { email: "zeynep@customer.test" } });
    expect(erase.json()).toEqual({ ticketsAnonymised: 2, messagesErased: 2 });

    const list = (await ctx.app.inject({ method: "GET", url: "/api/v1/tickets", headers: h })).json();
    const json = JSON.stringify(list);
    expect(json).not.toContain("zeynep");
    expect(json).not.toContain("Atatürk");
    // Nothing queued for that address remains.
    ctx.email.clear();
    await ctx.app.deps.flushOutbox();
    expect(ctx.email.sent.filter((m) => m.to === "zeynep@customer.test")).toHaveLength(0);
    // The audit trail records the erasure without the erased address.
    const log = (await ctx.app.inject({ method: "GET", url: "/api/v1/audit?action=privacy.contact_erased", headers: h })).json();
    expect(log.meta.total).toBe(1);
    expect(JSON.stringify(log)).not.toContain("zeynep");
  });

  it("lets a user export and delete their own account", async () => {
    const member = await addMember(ctx, owner.accessToken, "agent", `leaver-${Date.now()}@privacy.test`);
    const exp = await ctx.app.inject({ method: "GET", url: "/api/v1/me/export", headers: auth(member.accessToken) });
    expect(exp.statusCode).toBe(200);
    expect(exp.headers["content-disposition"]).toContain("attachment");
    expect(exp.json().profile.role).toBe("agent");
    expect(JSON.stringify(exp.json())).not.toMatch(/password|hash/i);

    expect((await ctx.app.inject({ method: "DELETE", url: "/api/v1/me", headers: auth(member.accessToken), payload: { password: "wrong-password-1" } })).statusCode).toBe(400);
    expect((await ctx.app.inject({ method: "DELETE", url: "/api/v1/me", headers: auth(member.accessToken), payload: { password: PASSWORD } })).statusCode).toBe(204);
    expect((await ctx.app.inject({ method: "GET", url: "/api/v1/me", headers: auth(member.accessToken) })).statusCode).toBe(401);
    // The owner cannot orphan the organisation.
    expect((await ctx.app.inject({ method: "DELETE", url: "/api/v1/me", headers: auth(owner.accessToken), payload: { password: PASSWORD } })).statusCode).toBe(400);
  });

  it("purges closed tickets past the organisation's retention period", async () => {
    const h = auth(owner.accessToken);
    await ctx.app.inject({ method: "PATCH", url: "/api/v1/org", headers: h, payload: { retentionDays: 30 } });
    const t = (await ctx.app.inject({ method: "POST", url: "/api/v1/tickets", headers: h, payload: { subject: "Old", body: "old ticket", contactEmail: "old@c.test" } })).json();
    await ctx.app.inject({ method: "PATCH", url: `/api/v1/tickets/${t.id}`, headers: h, payload: { status: "closed" } });
    expect((await runRetention(ctx.app.deps.db)).ticketsDeleted).toBe(0);
    const in40Days = new Date(Date.now() + 40 * 86_400_000);
    expect((await runRetention(ctx.app.deps.db, in40Days)).ticketsDeleted).toBe(1);
    const left = await ctx.app.deps.db.select().from(tickets);
    expect(left.find((x) => x.id === t.id)).toBeUndefined();
  });

  it("deletes the whole organisation only with password and slug confirmation", async () => {
    const o = await signup(ctx.app, { orgName: "Short Lived" });
    const wrong = await ctx.app.inject({ method: "DELETE", url: "/api/v1/org", headers: auth(o.accessToken), payload: { password: PASSWORD, confirmSlug: "nope" } });
    expect(wrong.statusCode).toBe(400);
    const ok = await ctx.app.inject({ method: "DELETE", url: "/api/v1/org", headers: auth(o.accessToken), payload: { password: PASSWORD, confirmSlug: o.slug } });
    expect(ok.statusCode).toBe(204);
    expect((await ctx.app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: o.email, password: PASSWORD }, remoteAddress: "10.99.0.1" })).statusCode).toBe(401);
  });
});

describe("platform security", () => {
  it("sends hardened security headers", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-security-policy"]).toContain("default-src 'self'");
    expect(res.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });

  it("lets only /health be read cross-origin, for the portfolio's wake-up ping", async () => {
    const health = await ctx.app.inject({ method: "GET", url: "/health" });
    expect(health.headers["cross-origin-resource-policy"]).toBe("cross-origin");
    const other = await ctx.app.inject({ method: "GET", url: "/api/v1/nope" });
    expect(other.headers["cross-origin-resource-policy"]).toBe("same-origin");
  });

  it("returns consistent JSON errors without leaking internals", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/api/v1/nope" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: { code: "not_found", message: "Route GET /api/v1/nope not found" } });
  });

  it("serves an OpenAPI 3.1 document covering the API", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/docs/json" });
    expect(res.statusCode).toBe(200);
    const doc = res.json();
    expect(doc.openapi).toBe("3.1.0");
    for (const p of ["/api/v1/auth/login", "/api/v1/tickets", "/api/v1/tickets/{id}/messages", "/api/v1/inbound/email", "/api/v1/privacy/contacts/erase"]) {
      expect(Object.keys(doc.paths)).toContain(p);
    }
  });

  it("reports readiness", async () => {
    expect((await ctx.app.inject({ method: "GET", url: "/ready" })).json()).toEqual({ status: "ready" });
  });
});
