import { and, desc, eq, gte, inArray, lte, ne, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { auditEvents, contacts, emailOutbox, messages, organizations, refreshTokens, tickets, users } from "../../db/schema.js";
import { DEMO_LOGIN } from "../../lib/demo.js";
import { audit } from "../../lib/audit.js";
import { badRequest, notFound, forbidden } from "../../lib/errors.js";
import { verifyPassword } from "../../lib/password.js";
import { normalizeEmail } from "../../lib/strings.js";
import { ErrorResponse, PageMeta, Pagination, bearer } from "../common.js";
import { inboundAddress } from "../tickets/service.js";
import { UserDto, toUserDto } from "../users/routes.js";

const ERASED = "[erased at the data subject's request]";

/** /me, /org, /audit and /privacy: account, organisation settings and GDPR/KVKK tooling. */
export async function accountRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const { db, config: cfg, triage } = app.deps;
  app.addHook("onRequest", app.authenticate);

  // ───────────── me ─────────────
  r.get(
    "/me",
    { schema: { tags: ["account"], summary: "Current user", security: bearer, response: { 200: UserDto.extend({ orgId: z.uuid() }) } } },
    async (req) => {
      const [u] = await db.select().from(users).where(eq(users.id, req.auth.id));
      return { ...toUserDto(u!), orgId: u!.orgId };
    },
  );

  r.get(
    "/me/export",
    {
      config: { rateLimit: { max: 5, timeWindow: "1 hour" } },
      schema: { tags: ["privacy"], summary: "Download all personal data held about you (GDPR Art. 15/20, KVKK Art. 11)", security: bearer },
    },
    async (req, reply) => {
      const [u] = await db.select().from(users).where(eq(users.id, req.auth.id));
      const [authored, sessions, events] = await Promise.all([
        db.select({ id: messages.id, ticketId: messages.ticketId, body: messages.body, isInternal: messages.isInternal, createdAt: messages.createdAt }).from(messages).where(eq(messages.authorUserId, req.auth.id)),
        db.select({ createdAt: refreshTokens.createdAt, expiresAt: refreshTokens.expiresAt, revokedAt: refreshTokens.revokedAt, ip: refreshTokens.ip, userAgent: refreshTokens.userAgent }).from(refreshTokens).where(eq(refreshTokens.userId, req.auth.id)),
        db.select({ action: auditEvents.action, ip: auditEvents.ip, createdAt: auditEvents.createdAt }).from(auditEvents).where(eq(auditEvents.actorUserId, req.auth.id)),
      ]);
      await audit(db, { orgId: req.auth.orgId, actorUserId: req.auth.id, action: "privacy.self_export", ip: req.ip });
      reply.header("Content-Disposition", `attachment; filename="relaydesk-export-${u!.id}.json"`);
      return {
        exportedAt: new Date().toISOString(),
        profile: toUserDto(u!),
        messagesAuthored: authored,
        sessions,
        activity: events,
      };
    },
  );

  r.delete(
    "/me",
    {
      schema: {
        tags: ["privacy"],
        summary: "Delete your account (right to erasure). Owners must delete the organisation instead.",
        security: bearer,
        body: z.object({ password: z.string().min(1).max(128) }),
        response: { 204: z.null(), 400: ErrorResponse },
      },
    },
    async (req, reply) => {
      const [u] = await db.select().from(users).where(eq(users.id, req.auth.id));
      if (!u!.passwordHash || !(await verifyPassword(u!.passwordHash, req.body.password))) throw badRequest("Password is incorrect");
      if (u!.role === "owner") throw badRequest("The owner cannot delete their account; delete the organisation or transfer ownership first");
      await db.transaction(async (tx) => {
        await audit(tx, { orgId: u!.orgId, actorUserId: null, action: "privacy.account_deleted", targetType: "user", targetId: u!.id, ip: req.ip });
        // Messages they wrote stay with the ticket (the organisation's business record) but lose the link to them.
        await tx.delete(users).where(eq(users.id, u!.id));
      });
      return reply.code(204).send(null);
    },
  );

  // ───────────── organisation ─────────────
  const OrgDto = z.object({
    id: z.uuid(),
    name: z.string(),
    slug: z.string(),
    inboundAddress: z.string(),
    settings: z.object({ aiEnabled: z.boolean(), retentionDays: z.number() }),
    aiProvider: z.enum(["claude", "heuristic"]),
    createdAt: z.date(),
  });
  const toOrgDto = (o: typeof organizations.$inferSelect): z.infer<typeof OrgDto> => ({
    id: o.id,
    name: o.name,
    slug: o.slug,
    inboundAddress: inboundAddress(o.slug, cfg.INBOUND_DOMAIN),
    settings: o.settings,
    aiProvider: triage.aiAvailable && o.settings.aiEnabled ? "claude" : "heuristic",
    createdAt: o.createdAt,
  });

  r.get("/org", { schema: { tags: ["organization"], summary: "Organisation details", security: bearer, response: { 200: OrgDto } } }, async (req) => {
    const [o] = await db.select().from(organizations).where(eq(organizations.id, req.auth.orgId));
    return toOrgDto(o!);
  });

  r.patch(
    "/org",
    {
      onRequest: [app.requireRole("owner", "admin")],
      schema: {
        tags: ["organization"],
        summary: "Update name, AI usage and data-retention policy (admin)",
        security: bearer,
        body: z.object({
          name: z.string().trim().min(2).max(80).optional(),
          aiEnabled: z.boolean().optional(),
          retentionDays: z.number().int().min(0).max(3650).optional(),
        }),
        response: { 200: OrgDto },
      },
    },
    async (req) => {
      const [o] = await db.select().from(organizations).where(eq(organizations.id, req.auth.orgId));
      const { name, ...settings } = req.body;
      const [updated] = await db
        .update(organizations)
        .set({ ...(name ? { name } : {}), settings: { ...o!.settings, ...settings } })
        .where(eq(organizations.id, o!.id))
        .returning();
      await audit(db, { orgId: o!.id, actorUserId: req.auth.id, action: "org.updated", ip: req.ip, metadata: { changes: req.body } });
      return toOrgDto(updated!);
    },
  );

  r.delete(
    "/org",
    {
      onRequest: [app.requireRole("owner")],
      schema: {
        tags: ["organization"],
        summary: "Permanently delete the organisation and all of its data (owner)",
        security: bearer,
        body: z.object({ password: z.string().min(1).max(128), confirmSlug: z.string() }),
        response: { 204: z.null(), 400: ErrorResponse, 403: ErrorResponse },
      },
    },
    async (req, reply) => {
      const [u] = await db.select().from(users).where(eq(users.id, req.auth.id));
      if (cfg.DEMO_ACCOUNT && req.auth.email === DEMO_LOGIN.email) throw forbidden("The shared demo cannot be deleted");
      const [o] = await db.select().from(organizations).where(eq(organizations.id, req.auth.orgId));
      if (req.body.confirmSlug !== o!.slug) throw badRequest("confirmSlug does not match the organisation slug");
      if (!u!.passwordHash || !(await verifyPassword(u!.passwordHash, req.body.password))) throw badRequest("Password is incorrect");
      await db.delete(organizations).where(eq(organizations.id, o!.id)); // cascades to every table
      app.log.info({ orgId: o!.id }, "organisation deleted");
      return reply.code(204).send(null);
    },
  );

  // ───────────── audit log ─────────────
  r.get(
    "/audit",
    {
      onRequest: [app.requireRole("owner", "admin")],
      schema: {
        tags: ["audit"],
        summary: "Security and activity audit log (admin)",
        security: bearer,
        querystring: Pagination.extend({ action: z.string().max(60).optional(), from: z.coerce.date().optional(), to: z.coerce.date().optional() }),
        response: {
          200: z.object({
            data: z.array(
              z.object({
                id: z.uuid(),
                action: z.string(),
                actorUserId: z.uuid().nullable(),
                targetType: z.string().nullable(),
                targetId: z.string().nullable(),
                ip: z.string().nullable(),
                metadata: z.record(z.string(), z.unknown()),
                createdAt: z.date(),
              }),
            ),
            meta: PageMeta,
          }),
        },
      },
    },
    async (req) => {
      const { page, pageSize, action, from, to } = req.query;
      const where: SQL[] = [eq(auditEvents.orgId, req.auth.orgId)];
      if (action) where.push(eq(auditEvents.action, action));
      if (from) where.push(gte(auditEvents.createdAt, from));
      if (to) where.push(lte(auditEvents.createdAt, to));
      const [rows, [agg]] = await Promise.all([
        db.select().from(auditEvents).where(and(...where)).orderBy(desc(auditEvents.createdAt)).limit(pageSize).offset((page - 1) * pageSize),
        db.select({ total: sql<number>`count(*)::int` }).from(auditEvents).where(and(...where)),
      ]);
      return { data: rows, meta: { page, pageSize, total: agg!.total } };
    },
  );

  // ───────────── data-subject requests for customers (contacts) ─────────────
  const SubjectBody = z.object({ email: z.email().max(254) });

  r.post(
    "/privacy/contacts/export",
    {
      onRequest: [app.requireRole("owner", "admin")],
      schema: { tags: ["privacy"], summary: "Export everything held about a customer (data-subject access request)", security: bearer, body: SubjectBody, response: { 200: z.record(z.string(), z.unknown()), 404: ErrorResponse } },
    },
    async (req) => {
      const [c] = await db.select().from(contacts).where(and(eq(contacts.orgId, req.auth.orgId), eq(contacts.email, normalizeEmail(req.body.email))));
      if (!c) throw notFound("Contact");
      const ts = await db.select().from(tickets).where(eq(tickets.contactId, c.id));
      const ids = ts.map((t) => t.id);
      const msgs = ids.length
        ? await db
            .select({ ticketId: messages.ticketId, authorType: messages.authorType, body: messages.body, createdAt: messages.createdAt })
            .from(messages)
            .where(and(inArray(messages.ticketId, ids), eq(messages.isInternal, false)))
        : [];
      await audit(db, { orgId: req.auth.orgId, actorUserId: req.auth.id, action: "privacy.contact_export", targetType: "contact", targetId: c.id, ip: req.ip });
      return {
        exportedAt: new Date().toISOString(),
        contact: { email: c.email, name: c.name, createdAt: c.createdAt },
        tickets: ts.map((t) => ({
          number: t.number,
          subject: t.subject,
          status: t.status,
          createdAt: t.createdAt,
          messages: msgs.filter((m) => m.ticketId === t.id).map(({ ticketId: _omit, ...m }) => m),
        })),
      };
    },
  );

  r.post(
    "/privacy/contacts/erase",
    {
      onRequest: [app.requireRole("owner", "admin")],
      schema: {
        tags: ["privacy"],
        summary: "Erase a customer's personal data (right to erasure). Tickets are kept, anonymised, for reporting.",
        security: bearer,
        body: SubjectBody,
        response: { 200: z.object({ ticketsAnonymised: z.number(), messagesErased: z.number() }), 404: ErrorResponse },
      },
    },
    async (req) => {
      const email = normalizeEmail(req.body.email);
      const [c] = await db.select().from(contacts).where(and(eq(contacts.orgId, req.auth.orgId), eq(contacts.email, email)));
      if (!c) throw notFound("Contact");
      const result = await db.transaction(async (tx) => {
        const ts = await tx
          .update(tickets)
          .set({ subject: ERASED, aiSummary: null, aiSuggestedReply: null, updatedAt: new Date() })
          .where(eq(tickets.contactId, c.id))
          .returning({ id: tickets.id });
        const ids = ts.map((t) => t.id);
        const ms = ids.length
          ? await tx.update(messages).set({ body: ERASED, emailMessageId: null }).where(and(inArray(messages.ticketId, ids), ne(messages.body, ERASED))).returning({ id: messages.id })
          : [];
        await tx.update(contacts).set({ email: `erased-${c.id}@invalid`, name: null, erasedAt: new Date() }).where(eq(contacts.id, c.id));
        await tx.delete(emailOutbox).where(and(eq(emailOutbox.orgId, req.auth.orgId), eq(emailOutbox.to, email)));
        // The audit entry records that an erasure happened, never the erased address.
        await audit(tx, { orgId: req.auth.orgId, actorUserId: req.auth.id, action: "privacy.contact_erased", targetType: "contact", targetId: c.id, ip: req.ip, metadata: { tickets: ids.length } });
        return { ticketsAnonymised: ids.length, messagesErased: ms.length };
      });
      return result;
    },
  );
}
