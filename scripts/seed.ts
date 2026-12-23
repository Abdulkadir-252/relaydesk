/**
 * Seeds a demo workspace so you can click around immediately.
 *   npm run seed   → owner: demo@relaydesk.local / demo-password-123
 */
import { eq } from "drizzle-orm";
import { TriageService } from "../src/ai/service.js";
import { loadConfig } from "../src/config.js";
import { createDatabase } from "../src/db/client.js";
import { messages, organizations, savedReplies, tickets, users } from "../src/db/schema.js";
import { hashPassword } from "../src/lib/password.js";
import { createTicket, inboundAddress } from "../src/modules/tickets/service.js";

const cfg = loadConfig({ JWT_SECRET: "seed-only-secret-seed-only-secret-0", ...process.env });
const database = createDatabase(cfg.DATABASE_URL);
await database.migrate();
const db = database.db;

const email = "demo@relaydesk.local";
/** Example saved replies. Added when the demo workspace has none. */
async function addSavedReplies(orgId: string) {
  const [any] = await db.select({ id: savedReplies.id }).from(savedReplies).where(eq(savedReplies.orgId, orgId)).limit(1);
  if (any) return;
  await db.insert(savedReplies).values([
    { orgId, title: "Refund started", body: "Hi {{name}},\n\nSorry about that. I've started your refund, and you should see it within 3–5 business days.\n\nThanks for your patience." },
    { orgId, title: "Ask for an order number", body: "Hi {{name}},\n\nHappy to help. Could you send me your order number? It starts with BC- and is in your confirmation email." },
    { orgId, title: "Reset your password", body: "Hi {{name}},\n\nPlease choose \"Forgot password?\" on the sign-in page. The link we email you works for 30 minutes. If it doesn't arrive, check your spam folder and let me know." },
  ]);
}

const [existing] = await db.select().from(users).where(eq(users.email, email));
if (existing) {
  await addSavedReplies(existing.orgId);
  console.log("Demo data already present. Sign in as demo@relaydesk.local / demo-password-123");
  await database.close();
  process.exit(0);
}

const passwordHash = await hashPassword("demo-password-123");
const [org] = await db.insert(organizations).values({ name: "Bosphorus Coffee Co.", slug: "bosphorus-coffee" }).returning();
const [owner] = await db.insert(users).values({ orgId: org!.id, email, name: "Elif Demir", role: "owner", passwordHash, emailVerifiedAt: new Date() }).returning();
const [agent] = await db
  .insert(users)
  .values({ orgId: org!.id, email: "can@relaydesk.local", name: "Can Yılmaz", role: "agent", passwordHash, emailVerifiedAt: new Date() })
  .returning();

const samples = [
  { from: "ayse.kaya@example.com", name: "Ayşe Kaya", subject: "Charged twice for my subscription", body: "Hi, I was charged twice for my monthly coffee subscription this month. Can you refund the duplicate payment please?", channel: "email" as const },
  { from: "j.miller@example.com", name: "James Miller", subject: "Checkout page error 500", body: "Every time I try to pay, the checkout page crashes with error 500. I can't complete my order.", channel: "web" as const },
  { from: "selin@example.com", name: "Selin Aksoy", subject: "How do I change my delivery address?", body: "How do I change the delivery address for my next order? Thanks!", channel: "web" as const },
  { from: "ops@cafe-istanbul.example", name: "Cafe Istanbul", subject: "URGENT: wholesale portal down", body: "Our whole team is blocked — the wholesale portal has been down since this morning. This is urgent, we have orders to place today.", channel: "email" as const },
  { from: "mert@example.com", name: "Mert Şahin", subject: "Feature idea: decaf option in bundles", body: "It would be great if the tasting bundles had a decaf option. Love your beans!", channel: "email" as const },
  { from: "lena@example.com", name: "Lena Fischer", subject: "Locked out of my account", body: "I can't log in anymore, it says my password is wrong but I'm sure it's correct. Frustrated.", channel: "email" as const },
];

await addSavedReplies(org!.id);

const triage = new TriageService(db, cfg, { warn: console.warn, error: console.error } as never);
for (const [i, s] of samples.entries()) {
  const t = await createTicket(db, {
    org: org!,
    contactEmail: s.from,
    contactName: s.name,
    subject: s.subject,
    body: s.body,
    channel: s.channel,
    acknowledge: false,
    replyToAddress: inboundAddress(org!.slug, cfg.INBOUND_DOMAIN),
  });
  await triage.run(org!.id, t.id);
  if (i === 0) {
    await db.insert(messages).values({ orgId: org!.id, ticketId: t.id, authorType: "agent", authorUserId: agent!.id, body: "Hi Ayşe, sorry about that! I can see the duplicate charge and have started the refund — you'll see it within 3–5 business days.", isInternal: false });
    await db.insert(messages).values({ orgId: org!.id, ticketId: t.id, authorType: "agent", authorUserId: agent!.id, body: "Refund issued in the payment dashboard, ref RF-2291.", isInternal: true });
    await db.update(tickets).set({ status: "pending", assigneeId: agent!.id }).where(eq(tickets.id, t.id));
  }
  if (i === 2) await db.update(tickets).set({ status: "resolved", closedAt: new Date(), assigneeId: owner!.id }).where(eq(tickets.id, t.id));
  if (i === 3) await db.update(tickets).set({ assigneeId: agent!.id }).where(eq(tickets.id, t.id));
}

console.log(`Seeded "${org!.name}". Sign in as demo@relaydesk.local / demo-password-123`);
await database.close();
