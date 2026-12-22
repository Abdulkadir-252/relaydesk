import { and, eq, inArray, isNotNull, lt } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { emailOutbox, organizations, tickets } from "../db/schema.js";
import { audit } from "../lib/audit.js";

/**
 * Storage limitation (GDPR Art. 5(1)(e) / KVKK Art. 4): delete closed tickets
 * older than each organisation's retention period, and delivered emails older
 * than 30 days (they contain message bodies).
 */
export async function runRetention(db: Db, now = new Date()): Promise<{ ticketsDeleted: number; emailsDeleted: number }> {
  let ticketsDeleted = 0;
  const orgs = await db.select().from(organizations);
  for (const org of orgs) {
    const days = org.settings.retentionDays;
    if (!days) continue;
    const cutoff = new Date(now.getTime() - days * 86_400_000);
    const deleted = await db
      .delete(tickets)
      .where(and(eq(tickets.orgId, org.id), inArray(tickets.status, ["closed", "resolved"]), isNotNull(tickets.closedAt), lt(tickets.closedAt, cutoff)))
      .returning({ id: tickets.id });
    if (deleted.length) {
      ticketsDeleted += deleted.length;
      await audit(db, { orgId: org.id, action: "retention.tickets_purged", metadata: { count: deleted.length, retentionDays: days } });
    }
  }
  const emails = await db
    .delete(emailOutbox)
    .where(and(eq(emailOutbox.status, "sent"), lt(emailOutbox.createdAt, new Date(now.getTime() - 30 * 86_400_000))))
    .returning({ id: emailOutbox.id });
  return { ticketsDeleted, emailsDeleted: emails.length };
}
