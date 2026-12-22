import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { contacts, messages, organizations, tickets, type Organization, type Ticket } from "../../db/schema.js";
import { audit } from "../../lib/audit.js";
import { normalizeEmail, ticketTag } from "../../lib/strings.js";
import { enqueueEmail } from "../../email/outbox.js";
import { ticketReceivedTemplate } from "../../email/templates.js";

export interface NewTicketInput {
  org: Organization;
  contactEmail: string;
  contactName?: string;
  subject: string;
  body: string;
  channel: "email" | "web" | "api";
  priority?: Ticket["priority"];
  emailMessageId?: string;
  actorUserId?: string;
  ip?: string;
  /** Send the "we received your request" email. */
  acknowledge: boolean;
  replyToAddress: string;
}

export async function upsertContact(db: Db, orgId: string, email: string, name?: string) {
  const normalized = normalizeEmail(email);
  const [row] = await db
    .insert(contacts)
    .values({ orgId, email: normalized, name: name ?? null })
    .onConflictDoUpdate({
      target: [contacts.orgId, contacts.email],
      // Re-contacting after an erasure is a new, lawful interaction: clear the erased flag.
      set: { name: sql`coalesce(excluded.name, ${contacts.name})`, erasedAt: null },
    })
    .returning();
  return row!;
}

export async function createTicket(db: Db, input: NewTicketInput): Promise<Ticket> {
  return db.transaction(async (tx) => {
    const contact = await upsertContact(tx, input.org.id, input.contactEmail, input.contactName);
    // Atomic per-organisation ticket counter.
    const [{ seq }] = (await tx
      .update(organizations)
      .set({ ticketSeq: sql`${organizations.ticketSeq} + 1` })
      .where(eq(organizations.id, input.org.id))
      .returning({ seq: organizations.ticketSeq })) as [{ seq: number }];

    const [ticket] = await tx
      .insert(tickets)
      .values({
        orgId: input.org.id,
        number: seq,
        subject: input.subject,
        channel: input.channel,
        priority: input.priority ?? "normal",
        contactId: contact.id,
      })
      .returning();

    await tx.insert(messages).values({
      orgId: input.org.id,
      ticketId: ticket!.id,
      authorType: "contact",
      body: input.body,
      emailMessageId: input.emailMessageId,
    });

    if (input.acknowledge) {
      await enqueueEmail(tx, {
        orgId: input.org.id,
        to: contact.email,
        template: "ticket_received",
        email: ticketReceivedTemplate({
          orgName: input.org.name,
          contactName: contact.name ?? "there",
          number: seq,
          subject: input.subject,
        }),
        headers: { "Reply-To": input.replyToAddress, "X-RelayDesk-Ticket": ticketTag(seq) },
      });
    }
    await audit(tx, {
      orgId: input.org.id,
      actorUserId: input.actorUserId,
      action: "ticket.created",
      targetType: "ticket",
      targetId: ticket!.id,
      ip: input.ip,
      metadata: { channel: input.channel, number: seq },
    });
    return ticket!;
  });
}

export async function findTicketByNumber(db: Db, orgId: string, number: number) {
  const [row] = await db.select().from(tickets).where(and(eq(tickets.orgId, orgId), eq(tickets.number, number)));
  return row;
}

export const inboundAddress = (slug: string, domain: string) => `${slug}@${domain}`;
