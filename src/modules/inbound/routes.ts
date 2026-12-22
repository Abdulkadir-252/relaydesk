import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { contacts, messages, organizations, tickets } from "../../db/schema.js";
import { audit } from "../../lib/audit.js";
import { hmacSha256Hex, safeEqualHex } from "../../lib/crypto.js";
import { AppError, notFound, unauthorized } from "../../lib/errors.js";
import { normalizeEmail, parseTicketTag, stripQuotedReply } from "../../lib/strings.js";
import { ErrorResponse } from "../common.js";
import { createTicket, findTicketByNumber, inboundAddress } from "../tickets/service.js";

const InboundEmail = z.object({
  from: z.email().max(254),
  fromName: z.string().max(120).optional(),
  to: z.string().max(254),
  subject: z.string().max(500).default("(no subject)"),
  text: z.string().max(100_000),
  messageId: z.string().max(500).optional(),
});

const MAX_CLOCK_SKEW_SECONDS = 300;

/**
 * Provider-agnostic inbound email webhook. Point your provider's inbound
 * parsing (Postmark, SendGrid, Mailgun, Cloudflare Email Workers…) at a small
 * adapter that posts this JSON shape, signed with INBOUND_WEBHOOK_SECRET:
 *   X-RelayDesk-Timestamp: <unix seconds>
 *   X-RelayDesk-Signature: hex(HMAC-SHA256(secret, `${timestamp}.${rawBody}`))
 */
export async function inboundRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const { db, config: cfg, triage } = app.deps;

  // Keep the exact bytes: the signature is over the raw body, not re-serialised JSON.
  app.addContentTypeParser("application/json", { parseAs: "buffer", bodyLimit: 512 * 1024 }, (req, body, done) => {
    (req as unknown as { rawBody: Buffer }).rawBody = body as Buffer;
    try {
      done(null, JSON.parse((body as Buffer).toString("utf8")));
    } catch {
      done(new AppError(400, "bad_request", "Body is not valid JSON"), undefined);
    }
  });

  app.addHook("preValidation", async (req) => {
    const secret = cfg.INBOUND_WEBHOOK_SECRET;
    if (!secret) throw new AppError(503, "inbound_disabled", "Inbound email is not configured");
    const ts = String(req.headers["x-relaydesk-timestamp"] ?? "");
    const sig = String(req.headers["x-relaydesk-signature"] ?? "");
    const age = Math.abs(Date.now() / 1000 - Number(ts));
    if (!/^\d{9,11}$/.test(ts) || !(age <= MAX_CLOCK_SKEW_SECONDS)) throw unauthorized("Stale or missing webhook timestamp");
    const raw = (req as unknown as { rawBody?: Buffer }).rawBody ?? Buffer.alloc(0);
    const expected = hmacSha256Hex(secret, Buffer.concat([Buffer.from(`${ts}.`), raw]));
    if (!/^[0-9a-f]{64}$/i.test(sig) || !safeEqualHex(sig.toLowerCase(), expected)) throw unauthorized("Invalid webhook signature");
  });

  r.post(
    "/email",
    {
      config: { rateLimit: { max: 600, timeWindow: "1 minute" } },
      schema: {
        tags: ["inbound"],
        summary: "Receive an inbound email (HMAC-signed webhook). Replies thread onto tickets via the [#number] subject tag.",
        body: InboundEmail,
        response: {
          201: z.object({ ticketId: z.uuid(), number: z.number(), threaded: z.boolean() }),
          401: ErrorResponse,
          404: ErrorResponse,
        },
      },
    },
    async (req, reply) => {
      const recipient = normalizeEmail(req.body.to.replace(/^.*<([^>]+)>.*$/, "$1"));
      const [local, domain] = recipient.split("@");
      if (domain !== cfg.INBOUND_DOMAIN.toLowerCase()) throw notFound("Mailbox");
      const slug = local!.split("+")[0]!;
      const [org] = await db.select().from(organizations).where(eq(organizations.slug, slug));
      if (!org) throw notFound("Mailbox");

      const from = normalizeEmail(req.body.from);
      const body = stripQuotedReply(req.body.text) || "(empty message)";
      const tag = parseTicketTag(req.body.subject);

      if (tag !== undefined) {
        const existing = await findTicketByNumber(db, org.id, tag);
        if (existing) {
          const [contact] = await db.select().from(contacts).where(eq(contacts.id, existing.contactId));
          // Only the ticket's own customer may append to it; anyone else opens a new ticket.
          if (contact && contact.email === from) {
            await db.transaction(async (tx) => {
              await tx.insert(messages).values({ orgId: org.id, ticketId: existing.id, authorType: "contact", body, emailMessageId: req.body.messageId });
              await tx
                .update(tickets)
                .set({ status: "open", updatedAt: new Date(), closedAt: null })
                .where(and(eq(tickets.id, existing.id), eq(tickets.orgId, org.id)));
              await audit(tx, { orgId: org.id, action: "ticket.customer_replied", targetType: "ticket", targetId: existing.id, metadata: { channel: "email" } });
            });
            reply.code(201);
            return { ticketId: existing.id, number: existing.number, threaded: true };
          }
        }
      }

      const ticket = await createTicket(db, {
        org,
        contactEmail: from,
        contactName: req.body.fromName,
        subject: req.body.subject.replace(/\[#\d+\]\s*/g, "").trim() || "(no subject)",
        body,
        channel: "email",
        emailMessageId: req.body.messageId,
        acknowledge: true,
        replyToAddress: inboundAddress(org.slug, cfg.INBOUND_DOMAIN),
      });
      triage.enqueue(org.id, ticket.id);
      reply.code(201);
      return { ticketId: ticket.id, number: ticket.number, threaded: false };
    },
  );
}
