import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { organizations } from "../../db/schema.js";
import { notFound } from "../../lib/errors.js";
import { ErrorResponse } from "../common.js";
import { createTicket, inboundAddress } from "../tickets/service.js";

/** Unauthenticated contact form endpoint (embed on a website). Heavily rate limited. */
export async function publicRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const { db, config: cfg, triage } = app.deps;

  r.post(
    "/:orgSlug/tickets",
    {
      config: { rateLimit: { max: 5, timeWindow: "1 hour" } },
      schema: {
        tags: ["public"],
        summary: "Submit a support request from a public contact form",
        params: z.object({ orgSlug: z.string().regex(/^[a-z0-9-]{1,60}$/) }),
        body: z.object({
          email: z.email().max(254),
          name: z.string().trim().max(120).optional(),
          subject: z.string().trim().min(3).max(200),
          message: z.string().trim().min(10).max(10_000),
          /** Honeypot: real users never fill this hidden field. */
          website: z.string().max(0, "spam").optional(),
          consent: z.literal(true, { error: "Consent to processing is required" }),
        }),
        response: { 202: z.object({ message: z.string(), number: z.number() }), 404: ErrorResponse },
      },
    },
    async (req, reply) => {
      const [org] = await db.select().from(organizations).where(eq(organizations.slug, req.params.orgSlug));
      if (!org) throw notFound("Organisation");
      const ticket = await createTicket(db, {
        org,
        contactEmail: req.body.email,
        contactName: req.body.name,
        subject: req.body.subject,
        body: req.body.message,
        channel: "web",
        ip: req.ip,
        acknowledge: true,
        replyToAddress: inboundAddress(org.slug, cfg.INBOUND_DOMAIN),
      });
      triage.enqueue(org.id, ticket.id);
      return reply.code(202).send({ message: "Thanks! We've received your request and emailed you a confirmation.", number: ticket.number });
    },
  );
}
