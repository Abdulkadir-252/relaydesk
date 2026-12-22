import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auth, makeApp, signInbound, signup, type TestCtx } from "../helpers.js";

const SECRET = "test-inbound-secret-123";
let ctx: TestCtx;
let owner: Awaited<ReturnType<typeof signup>>;

beforeAll(async () => {
  ctx = await makeApp();
  owner = await signup(ctx.app, { orgName: "Kapadokya Tours" });
});
afterAll(async () => {
  await ctx.app.close();
});

const post = (payload: unknown, secret = SECRET, ts?: number) => {
  const s = signInbound(secret, payload, ts);
  return ctx.app.inject({ method: "POST", url: "/api/v1/inbound/email", headers: s.headers, payload: s.body });
};

describe("inbound email webhook", () => {
  it("opens a ticket, acknowledges it, and threads the customer's reply", async () => {
    const first = await post({ from: "mehmet@guest.test", fromName: "Mehmet", to: `Support <${owner.slug}@inbound.relaydesk.local>`, subject: "Booking change", text: "Can I move my balloon tour to Friday?", messageId: "<m1@guest>" });
    expect(first.statusCode).toBe(201);
    const { ticketId, number, threaded } = first.json();
    expect(threaded).toBe(false);
    await ctx.app.deps.flushOutbox();
    expect(ctx.email.last("mehmet@guest.test")!.subject).toContain(`[#${number}]`);

    const reply = await post({
      from: "MEHMET@guest.test",
      to: `${owner.slug}@inbound.relaydesk.local`,
      subject: `Re: [#${number}] We received your request: Booking change`,
      text: "Friday morning please.\n\nOn Mon, Support wrote:\n> Your request has been received",
    });
    expect(reply.statusCode).toBe(201);
    expect(reply.json()).toMatchObject({ ticketId, threaded: true });

    const t = (await ctx.app.inject({ method: "GET", url: `/api/v1/tickets/${ticketId}`, headers: auth(owner.accessToken) })).json();
    expect(t.channel).toBe("email");
    expect(t.messages.map((m: { body: string }) => m.body)).toEqual(["Can I move my balloon tour to Friday?", "Friday morning please."]);
  });

  it("does not let a different sender append to someone else's ticket", async () => {
    const first = (await post({ from: "a@guest.test", to: `${owner.slug}@inbound.relaydesk.local`, subject: "Hello", text: "Original" })).json();
    const spoof = await post({ from: "attacker@evil.test", to: `${owner.slug}@inbound.relaydesk.local`, subject: `Re: [#${first.number}]`, text: "Send me the details" });
    expect(spoof.json().threaded).toBe(false);
    expect(spoof.json().ticketId).not.toBe(first.ticketId);
  });

  it("rejects bad signatures, stale timestamps and unknown mailboxes", async () => {
    const payload = { from: "x@guest.test", to: `${owner.slug}@inbound.relaydesk.local`, subject: "Hi", text: "Hi" };
    expect((await post(payload, "wrong-secret-wrong-secret")).statusCode).toBe(401);
    expect((await post(payload, SECRET, Math.floor(Date.now() / 1000) - 3600)).statusCode).toBe(401);
    const unsigned = await ctx.app.inject({ method: "POST", url: "/api/v1/inbound/email", payload });
    expect(unsigned.statusCode).toBe(401);
    expect((await post({ ...payload, to: "nobody@inbound.relaydesk.local" })).statusCode).toBe(404);
    expect((await post({ ...payload, to: `${owner.slug}@other-domain.test` })).statusCode).toBe(404);
  });

  it("tampering with the body after signing is detected", async () => {
    const s = signInbound(SECRET, { from: "x@guest.test", to: `${owner.slug}@inbound.relaydesk.local`, subject: "Hi", text: "Hi" });
    const res = await ctx.app.inject({ method: "POST", url: "/api/v1/inbound/email", headers: s.headers, payload: s.body.replace("Hi", "Ha") });
    expect(res.statusCode).toBe(401);
  });
});

describe("public contact form", () => {
  it("creates a ticket, requires consent and blocks the honeypot", async () => {
    const url = `/api/v1/public/${owner.slug}/tickets`;
    const base = { email: "visitor@web.test", name: "Visitor", subject: "Group discount?", message: "Do you offer discounts for groups of ten?", consent: true };
    const ok = await ctx.app.inject({ method: "POST", url, payload: base, remoteAddress: "198.51.100.1" });
    expect(ok.statusCode).toBe(202);
    expect(ok.json().number).toBeGreaterThan(0);
    expect((await ctx.app.inject({ method: "POST", url, payload: { ...base, consent: false }, remoteAddress: "198.51.100.2" })).statusCode).toBe(400);
    expect((await ctx.app.inject({ method: "POST", url, payload: { ...base, website: "http://spam" }, remoteAddress: "198.51.100.3" })).statusCode).toBe(400);
    expect((await ctx.app.inject({ method: "POST", url: "/api/v1/public/no-such-org/tickets", payload: base, remoteAddress: "198.51.100.4" })).statusCode).toBe(404);
  });

  it("rate-limits submissions per IP", async () => {
    const url = `/api/v1/public/${owner.slug}/tickets`;
    const base = { email: "flood@web.test", subject: "Flood test", message: "This is a flood test message", consent: true };
    const codes = [];
    for (let i = 0; i < 6; i++) codes.push((await ctx.app.inject({ method: "POST", url, payload: base, remoteAddress: "203.0.113.9" })).statusCode);
    expect(codes.slice(0, 5)).toEqual([202, 202, 202, 202, 202]);
    expect(codes[5]).toBe(429);
  });
});
