import { and, count, desc, eq, ilike, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { contacts, messages, organizations, tickets, users } from "../../db/schema.js";
import { audit } from "../../lib/audit.js";
import { badRequest, notFound } from "../../lib/errors.js";
import { ticketTag } from "../../lib/strings.js";
import { enqueueEmail } from "../../email/outbox.js";
import { agentReplyTemplate, ticketAssignedTemplate } from "../../email/templates.js";
import { ErrorResponse, IdParams, PageMeta, Pagination, bearer } from "../common.js";
import { createTicket, inboundAddress } from "./service.js";

const Status = z.enum(["open", "pending", "resolved", "closed"]);
const Priority = z.enum(["low", "normal", "high", "urgent"]);

export const TicketDto = z.object({
  id: z.uuid(),
  number: z.number(),
  subject: z.string(),
  status: Status,
  priority: Priority,
  category: z.string().nullable(),
  channel: z.enum(["email", "web", "api"]),
  contact: z.object({ id: z.uuid(), email: z.string(), name: z.string().nullable() }),
  assigneeId: z.uuid().nullable(),
  ai: z.object({
    summary: z.string().nullable(),
    suggestedReply: z.string().nullable(),
    sentiment: z.string().nullable(),
    source: z.string().nullable(),
    triagedAt: z.date().nullable(),
  }),
  createdAt: z.date(),
  updatedAt: z.date(),
});

const MessageDto = z.object({
  id: z.uuid(),
  authorType: z.enum(["contact", "agent", "system"]),
  authorUserId: z.uuid().nullable(),
  body: z.string(),
  isInternal: z.boolean(),
  createdAt: z.date(),
});

type Row = { ticket: typeof tickets.$inferSelect; contact: typeof contacts.$inferSelect };
const toDto = ({ ticket: t, contact: c }: Row): z.infer<typeof TicketDto> => ({
  id: t.id,
  number: t.number,
  subject: t.subject,
  status: t.status,
  priority: t.priority,
  category: t.category,
  channel: t.channel,
  contact: { id: c.id, email: c.email, name: c.name },
  assigneeId: t.assigneeId,
  ai: { summary: t.aiSummary, suggestedReply: t.aiSuggestedReply, sentiment: t.aiSentiment, source: t.triageSource, triagedAt: t.triagedAt },
  createdAt: t.createdAt,
  updatedAt: t.updatedAt,
});

export async function ticketRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const { db, triage, config: cfg } = app.deps;
  app.addHook("onRequest", app.authenticate);

  async function loadTicket(orgId: string, id: string) {
    const [row] = await db
      .select({ ticket: tickets, contact: contacts })
      .from(tickets)
      .innerJoin(contacts, eq(contacts.id, tickets.contactId))
      .where(and(eq(tickets.id, id), eq(tickets.orgId, orgId)));
    if (!row) throw notFound("Ticket");
    return row;
  }

  r.get(
    "",
    {
      schema: {
        tags: ["tickets"],
        summary: "List tickets with filters and pagination",
        security: bearer,
        querystring: Pagination.extend({
          status: z.union([Status, z.array(Status)]).optional(),
          priority: Priority.optional(),
          assignee: z.union([z.uuid(), z.literal("me"), z.literal("none")]).optional(),
          q: z.string().trim().max(100).optional(),
        }),
        response: { 200: z.object({ data: z.array(TicketDto), meta: PageMeta }) },
      },
    },
    async (req) => {
      const { page, pageSize, status, priority, assignee, q } = req.query;
      const where: SQL[] = [eq(tickets.orgId, req.auth.orgId)];
      if (status) where.push(inArray(tickets.status, Array.isArray(status) ? status : [status]));
      if (priority) where.push(eq(tickets.priority, priority));
      if (assignee === "me") where.push(eq(tickets.assigneeId, req.auth.id));
      else if (assignee === "none") where.push(isNull(tickets.assigneeId));
      else if (assignee) where.push(eq(tickets.assigneeId, assignee));
      if (q) {
        const like = `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
        where.push(or(ilike(tickets.subject, like), ilike(contacts.email, like))!);
      }
      const cond = and(...where);
      const filtered = cond;

      const [rows, [{ total }]] = (await Promise.all([
        db
          .select({ ticket: tickets, contact: contacts })
          .from(tickets)
          .innerJoin(contacts, eq(contacts.id, tickets.contactId))
          .where(filtered)
          .orderBy(desc(tickets.updatedAt))
          .limit(pageSize)
          .offset((page - 1) * pageSize),
        db.select({ total: count() }).from(tickets).innerJoin(contacts, eq(contacts.id, tickets.contactId)).where(filtered),
      ])) as [Row[], [{ total: number }]];
      return { data: rows.map(toDto), meta: { page, pageSize, total } };
    },
  );

  r.post(
    "",
    {
      schema: {
        tags: ["tickets"],
        summary: "Create a ticket on behalf of a customer",
        security: bearer,
        body: z.object({
          subject: z.string().trim().min(1).max(200),
          body: z.string().trim().min(1).max(20_000),
          contactEmail: z.email().max(254),
          contactName: z.string().trim().max(120).optional(),
          priority: Priority.optional(),
          notifyContact: z.boolean().default(true),
        }),
        response: { 201: TicketDto },
      },
    },
    async (req, reply) => {
      const [org] = await db.select().from(organizations).where(eq(organizations.id, req.auth.orgId));
      const ticket = await createTicket(db, {
        org: org!,
        contactEmail: req.body.contactEmail,
        contactName: req.body.contactName,
        subject: req.body.subject,
        body: req.body.body,
        priority: req.body.priority,
        channel: "api",
        actorUserId: req.auth.id,
        ip: req.ip,
        acknowledge: req.body.notifyContact,
        replyToAddress: inboundAddress(org!.slug, cfg.INBOUND_DOMAIN),
      });
      triage.enqueue(req.auth.orgId, ticket.id);
      reply.code(201);
      return toDto(await loadTicket(req.auth.orgId, ticket.id));
    },
  );

  r.get(
    "/stats",
    {
      schema: {
        tags: ["tickets"],
        summary: "Counts for the top of the inbox",
        security: bearer,
        response: { 200: z.object({ open: z.number(), urgent: z.number(), unassigned: z.number(), resolvedLast7Days: z.number() }) },
      },
    },
    async (req) => {
      const unfinished = sql`${tickets.status} in ('open', 'pending')`;
      const [row] = await db
        .select({
          open: sql<number>`(count(*) filter (where ${tickets.status} = 'open'))::int`,
          urgent: sql<number>`(count(*) filter (where ${unfinished} and ${tickets.priority} = 'urgent'))::int`,
          unassigned: sql<number>`(count(*) filter (where ${unfinished} and ${tickets.assigneeId} is null))::int`,
          resolvedLast7Days: sql<number>`(count(*) filter (where ${tickets.closedAt} > now() - interval '7 days'))::int`,
        })
        .from(tickets)
        .where(eq(tickets.orgId, req.auth.orgId));
      return row!;
    },
  );

  r.get(
    "/:id",
    {
      schema: {
        tags: ["tickets"],
        summary: "Get a ticket with its full conversation",
        security: bearer,
        params: IdParams,
        response: { 200: TicketDto.extend({ messages: z.array(MessageDto) }), 404: ErrorResponse },
      },
    },
    async (req) => {
      const row = await loadTicket(req.auth.orgId, req.params.id);
      const thread = await db.select().from(messages).where(eq(messages.ticketId, row.ticket.id)).orderBy(messages.createdAt);
      return { ...toDto(row), messages: thread };
    },
  );

  r.patch(
    "/:id",
    {
      schema: {
        tags: ["tickets"],
        summary: "Update status, priority, category or assignee",
        security: bearer,
        params: IdParams,
        body: z
          .object({
            status: Status.optional(),
            priority: Priority.optional(),
            category: z.string().trim().max(40).nullable().optional(),
            assigneeId: z.uuid().nullable().optional(),
          })
          .refine((b) => Object.keys(b).length > 0, "Provide at least one field"),
        response: { 200: TicketDto, 400: ErrorResponse, 404: ErrorResponse },
      },
    },
    async (req) => {
      const row = await loadTicket(req.auth.orgId, req.params.id);
      const b = req.body;
      let assignee: typeof users.$inferSelect | undefined;
      if (b.assigneeId) {
        [assignee] = await db.select().from(users).where(and(eq(users.id, b.assigneeId), eq(users.orgId, req.auth.orgId), eq(users.isActive, true)));
        if (!assignee) throw badRequest("Assignee must be an active member of this organisation");
      }
      await db.transaction(async (tx) => {
        await tx
          .update(tickets)
          .set({
            ...b,
            updatedAt: new Date(),
            ...(b.status ? { closedAt: b.status === "closed" || b.status === "resolved" ? new Date() : null } : {}),
          })
          .where(eq(tickets.id, row.ticket.id));
        if (assignee && assignee.id !== row.ticket.assigneeId && assignee.id !== req.auth.id) {
          await enqueueEmail(tx, {
            orgId: req.auth.orgId,
            to: assignee.email,
            template: "ticket_assigned",
            email: ticketAssignedTemplate({
              agentName: assignee.name,
              number: row.ticket.number,
              subject: row.ticket.subject,
              link: `${cfg.APP_URL}/#/tickets/${row.ticket.id}`,
            }),
          });
        }
        await audit(tx, {
          orgId: req.auth.orgId,
          actorUserId: req.auth.id,
          action: "ticket.updated",
          targetType: "ticket",
          targetId: row.ticket.id,
          ip: req.ip,
          metadata: { changes: b },
        });
      });
      return toDto(await loadTicket(req.auth.orgId, row.ticket.id));
    },
  );

  r.post(
    "/:id/messages",
    {
      schema: {
        tags: ["tickets"],
        summary: "Reply to the customer (emailed) or add an internal note",
        security: bearer,
        params: IdParams,
        body: z.object({ body: z.string().trim().min(1).max(20_000), internal: z.boolean().default(false) }),
        response: { 201: MessageDto, 404: ErrorResponse },
      },
    },
    async (req, reply) => {
      const row = await loadTicket(req.auth.orgId, req.params.id);
      const [org] = await db.select().from(organizations).where(eq(organizations.id, req.auth.orgId));
      const msg = await db.transaction(async (tx) => {
        const [m] = await tx
          .insert(messages)
          .values({
            orgId: req.auth.orgId,
            ticketId: row.ticket.id,
            authorType: "agent",
            authorUserId: req.auth.id,
            body: req.body.body,
            isInternal: req.body.internal,
          })
          .returning();
        await tx
          .update(tickets)
          .set({
            updatedAt: new Date(),
            // A public reply hands the ticket back to the customer.
            ...(req.body.internal ? {} : { status: "pending" as const, assigneeId: row.ticket.assigneeId ?? req.auth.id }),
          })
          .where(eq(tickets.id, row.ticket.id));
        if (!req.body.internal && !row.contact.erasedAt) {
          await enqueueEmail(tx, {
            orgId: req.auth.orgId,
            to: row.contact.email,
            template: "agent_reply",
            email: agentReplyTemplate({
              orgName: org!.name,
              agentName: req.auth.name,
              number: row.ticket.number,
              subject: row.ticket.subject,
              body: req.body.body,
            }),
            headers: { "Reply-To": inboundAddress(org!.slug, cfg.INBOUND_DOMAIN), "X-RelayDesk-Ticket": ticketTag(row.ticket.number) },
          });
        }
        return m!;
      });
      reply.code(201);
      return msg;
    },
  );

  r.post(
    "/:id/triage",
    {
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
      schema: {
        tags: ["tickets"],
        summary: "Re-run AI triage now (Claude if configured, otherwise the offline classifier)",
        security: bearer,
        params: IdParams,
        response: { 200: TicketDto, 404: ErrorResponse },
      },
    },
    async (req) => {
      await loadTicket(req.auth.orgId, req.params.id);
      await triage.run(req.auth.orgId, req.params.id);
      return toDto(await loadTicket(req.auth.orgId, req.params.id));
    },
  );

  r.delete(
    "/:id",
    {
      onRequest: [app.requireRole("owner", "admin")],
      schema: { tags: ["tickets"], summary: "Permanently delete a ticket (admin)", security: bearer, params: IdParams, response: { 204: z.null(), 404: ErrorResponse } },
    },
    async (req, reply) => {
      const row = await loadTicket(req.auth.orgId, req.params.id);
      await db.delete(tickets).where(eq(tickets.id, row.ticket.id));
      await audit(db, {
        orgId: req.auth.orgId,
        actorUserId: req.auth.id,
        action: "ticket.deleted",
        targetType: "ticket",
        targetId: row.ticket.id,
        ip: req.ip,
        metadata: { number: row.ticket.number },
      });
      return reply.code(204).send(null);
    },
  );
}
