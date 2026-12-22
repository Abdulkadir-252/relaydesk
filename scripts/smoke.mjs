// End-to-end smoke test against a running server with real PostgreSQL and Mailpit (used in CI).
const API = process.env.API_URL ?? "http://localhost:3000";
const MAILPIT = process.env.MAILPIT_URL ?? "http://localhost:8025";

async function call(method, path, body, token) {
  const res = await fetch(API + path, {
    method,
    headers: { ...(body ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = res.status === 204 ? null : await res.json();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(json)}`);
  return json;
}

async function waitForMail(to, subjectPart) {
  for (let i = 0; i < 40; i++) {
    const r = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`).then((x) => x.json());
    const hit = r.messages?.find((m) => m.Subject.includes(subjectPart));
    if (hit) return hit;
    await new Promise((s) => setTimeout(s, 500));
  }
  throw new Error(`no email to ${to} containing "${subjectPart}"`);
}

const owner = `owner-${Date.now()}@smoke.test`;
const s = await call("POST", "/api/v1/auth/signup", { orgName: "Smoke Test Ltd", name: "Smoke Owner", email: owner, password: "smoke-test-password-1" });
await waitForMail(owner, "Confirm your email");
console.log("✓ signup + verification email delivered via SMTP");

const t = await call("POST", "/api/v1/tickets", { subject: "Refund request", body: "I was charged twice", contactEmail: "customer@smoke.test" }, s.accessToken);
await waitForMail("customer@smoke.test", `[#${t.number}]`);
await call("POST", `/api/v1/tickets/${t.id}/messages`, { body: "Refund on its way!" }, s.accessToken);
await waitForMail("customer@smoke.test", `Re: [#${t.number}]`);
console.log("✓ ticket acknowledgement and agent reply emails delivered");

let got;
for (let i = 0; i < 20; i++) {
  got = await call("GET", `/api/v1/tickets/${t.id}`, undefined, s.accessToken);
  if (got.ai.triagedAt) break;
  await new Promise((r) => setTimeout(r, 250));
}
if (got.category !== "billing" || got.ai.source !== "heuristic") throw new Error(`unexpected triage ${JSON.stringify(got.ai)}`);
console.log("✓ triage applied (offline classifier)");

await call("POST", "/api/v1/privacy/contacts/erase", { email: "customer@smoke.test" }, s.accessToken);
const after = await call("GET", `/api/v1/tickets/${t.id}`, undefined, s.accessToken);
if (JSON.stringify(after).includes("customer@smoke.test")) throw new Error("erasure failed");
console.log("✓ GDPR erasure on PostgreSQL");
