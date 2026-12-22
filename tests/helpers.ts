import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import type { Triager } from "../src/ai/types.js";
import { testConfig } from "../src/config.js";
import { MemoryEmailProvider } from "../src/email/providers.js";
import { hmacSha256Hex } from "../src/lib/crypto.js";

export const PASSWORD = "correct-horse-battery-9";

export interface TestCtx {
  app: FastifyInstance;
  email: MemoryEmailProvider;
}

export async function makeApp(opts: { triager?: Triager; env?: Record<string, string> } = {}): Promise<TestCtx> {
  const email = new MemoryEmailProvider();
  const app = await buildApp(testConfig(opts.env), { email, triager: opts.triager });
  await app.ready();
  return { app, email };
}

let seq = 0;
export async function signup(app: FastifyInstance, overrides: Partial<{ orgName: string; email: string; name: string }> = {}) {
  seq++;
  const body = {
    orgName: overrides.orgName ?? `Acme ${seq}`,
    name: overrides.name ?? "Owner Person",
    email: overrides.email ?? `owner${seq}-${Date.now()}@acme.test`,
    password: PASSWORD,
  };
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/signup", payload: body, remoteAddress: `10.${Math.floor(seq / 250)}.${seq % 250}.7` });
  if (res.statusCode !== 201) throw new Error(`signup failed: ${res.statusCode} ${res.body}`);
  const json = res.json() as { accessToken: string; refreshToken: string };
  const me = (await app.inject({ method: "GET", url: "/api/v1/org", headers: auth(json.accessToken) })).json() as { id: string; slug: string };
  return { ...json, email: body.email, orgId: me.id, slug: me.slug };
}

export const auth = (token: string) => ({ authorization: `Bearer ${token}` });

/** Extract the token from the first link in an email body. */
export function tokenFromEmail(text: string): string {
  const m = /token=([A-Za-z0-9_-]+)/.exec(text);
  if (!m) throw new Error(`no token in email: ${text}`);
  return m[1]!;
}

export function signInbound(secret: string, payload: unknown, ts = Math.floor(Date.now() / 1000)) {
  const body = JSON.stringify(payload);
  return {
    body,
    headers: {
      "content-type": "application/json",
      "x-relaydesk-timestamp": String(ts),
      "x-relaydesk-signature": hmacSha256Hex(secret, `${ts}.${body}`),
    },
  };
}

/** Invite a teammate and accept the invite; returns their access token. */
export async function addMember(ctx: TestCtx, ownerToken: string, role: "admin" | "agent", email: string) {
  const inv = await ctx.app.inject({ method: "POST", url: "/api/v1/users/invite", headers: auth(ownerToken), payload: { email, role } });
  if (inv.statusCode !== 201) throw new Error(`invite failed: ${inv.body}`);
  await ctx.app.deps.flushOutbox();
  const token = tokenFromEmail(ctx.email.last(email)!.text);
  const acc = await ctx.app.inject({ method: "POST", url: "/api/v1/auth/accept-invite", payload: { token, name: `${role} member`, password: PASSWORD } });
  if (acc.statusCode !== 200) throw new Error(`accept failed: ${acc.body}`);
  return { accessToken: (acc.json() as { accessToken: string }).accessToken, id: (inv.json() as { id: string }).id };
}
