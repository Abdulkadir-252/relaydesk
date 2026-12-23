import { and, asc, count, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { savedReplies, type SavedReply } from "../../db/schema.js";
import { audit } from "../../lib/audit.js";
import { conflict, notFound } from "../../lib/errors.js";
import { ErrorResponse, IdParams, bearer } from "../common.js";

const MAX_PER_ORG = 200;

const SavedReplyDto = z.object({ id: z.uuid(), title: z.string(), body: z.string(), updatedAt: z.date() });
const SavedReplyBody = z.object({
  title: z.string().trim().min(1).max(80),
  /** {{name}} is replaced with the customer's first name when an agent inserts the reply. */
  body: z.string().trim().min(1).max(5000),
});
const toDto = (r: SavedReply): z.infer<typeof SavedReplyDto> => ({ id: r.id, title: r.title, body: r.body, updatedAt: r.updatedAt });

/** Shared by the whole team: any member can add, edit and delete, and every change is in the audit log. */
export async function savedReplyRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const { db } = app.deps;
  app.addHook("onRequest", app.authenticate);

  r.get("", { schema: { tags: ["saved replies"], summary: "List saved replies", security: bearer, response: { 200: z.object({ data: z.array(SavedReplyDto) }) } } }, async (req) => {
    const rows = await db.select().from(savedReplies).where(eq(savedReplies.orgId, req.auth.orgId)).orderBy(asc(savedReplies.title));
    return { data: rows.map(toDto) };
  });

  r.post(
    "",
    { schema: { tags: ["saved replies"], summary: "Add a saved reply", security: bearer, body: SavedReplyBody, response: { 201: SavedReplyDto, 409: ErrorResponse } } },
    async (req, reply) => {
      const [used] = await db.select({ n: count() }).from(savedReplies).where(eq(savedReplies.orgId, req.auth.orgId));
      if (used!.n >= MAX_PER_ORG) throw conflict(`You can keep up to ${MAX_PER_ORG} saved replies`);
      const [row] = await db.insert(savedReplies).values({ orgId: req.auth.orgId, ...req.body }).onConflictDoNothing().returning();
      if (!row) throw conflict("A saved reply with this title already exists");
      await audit(db, { orgId: req.auth.orgId, actorUserId: req.auth.id, action: "saved_reply.created", targetType: "saved_reply", targetId: row.id, ip: req.ip });
      return reply.code(201).send(toDto(row));
    },
  );

  r.put(
    "/:id",
    { schema: { tags: ["saved replies"], summary: "Change a saved reply", security: bearer, params: IdParams, body: SavedReplyBody, response: { 200: SavedReplyDto, 404: ErrorResponse, 409: ErrorResponse } } },
    async (req) => {
      const [same] = await db.select({ id: savedReplies.id }).from(savedReplies).where(and(eq(savedReplies.orgId, req.auth.orgId), eq(savedReplies.title, req.body.title)));
      if (same && same.id !== req.params.id) throw conflict("A saved reply with this title already exists");
      const [row] = await db.update(savedReplies).set({ ...req.body, updatedAt: new Date() }).where(and(eq(savedReplies.id, req.params.id), eq(savedReplies.orgId, req.auth.orgId))).returning();
      if (!row) throw notFound("Saved reply");
      await audit(db, { orgId: req.auth.orgId, actorUserId: req.auth.id, action: "saved_reply.updated", targetType: "saved_reply", targetId: row.id, ip: req.ip });
      return toDto(row);
    },
  );

  r.delete(
    "/:id",
    { schema: { tags: ["saved replies"], summary: "Delete a saved reply", security: bearer, params: IdParams, response: { 204: z.null(), 404: ErrorResponse } } },
    async (req, reply) => {
      const [row] = await db.delete(savedReplies).where(and(eq(savedReplies.id, req.params.id), eq(savedReplies.orgId, req.auth.orgId))).returning({ id: savedReplies.id });
      if (!row) throw notFound("Saved reply");
      await audit(db, { orgId: req.auth.orgId, actorUserId: req.auth.id, action: "saved_reply.deleted", targetType: "saved_reply", targetId: row.id, ip: req.ip });
      return reply.code(204).send(null);
    },
  );
}
