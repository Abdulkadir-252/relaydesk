import { and, eq } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { messages, organizations, tickets } from "../db/schema.js";
import { ClaudeTriager } from "./claude.js";
import { HeuristicTriager } from "./heuristic.js";
import type { Triager, TriageResult } from "./types.js";

/**
 * Runs triage off the request path. Uses Claude when an API key is configured
 * and the organisation has AI enabled; otherwise (or on any model error) the
 * offline heuristic triager, so tickets are always triaged.
 */
export class TriageService {
  private readonly pending = new Set<Promise<void>>();
  private readonly fallback = new HeuristicTriager();
  private readonly ai: Triager | undefined;

  constructor(
    private readonly db: Db,
    cfg: Config,
    private readonly log: FastifyBaseLogger,
    aiOverride?: Triager,
  ) {
    this.ai = aiOverride ?? (cfg.ANTHROPIC_API_KEY ? new ClaudeTriager(cfg.ANTHROPIC_API_KEY, cfg.AI_MODEL, cfg.AI_REDACT_PII) : undefined);
  }

  get aiAvailable(): boolean {
    return this.ai !== undefined;
  }

  /** Fire-and-forget; errors are logged, never thrown to the caller. */
  enqueue(orgId: string, ticketId: string): void {
    const p: Promise<void> = this.run(orgId, ticketId)
      .then(() => undefined)
      .catch((err) => this.log.error({ err, ticketId }, "triage failed"))
      .finally(() => this.pending.delete(p));
    this.pending.add(p);
  }

  /** Wait for in-flight triage jobs (used by tests and graceful shutdown). */
  async drain(): Promise<void> {
    while (this.pending.size) await Promise.allSettled([...this.pending]);
  }

  async run(orgId: string, ticketId: string): Promise<TriageResult & { source: string }> {
    const [row] = await this.db
      .select({ ticket: tickets, org: organizations })
      .from(tickets)
      .innerJoin(organizations, eq(organizations.id, tickets.orgId))
      .where(and(eq(tickets.id, ticketId), eq(tickets.orgId, orgId)));
    if (!row) throw new Error("ticket not found");

    const thread = await this.db
      .select({ body: messages.body })
      .from(messages)
      .where(and(eq(messages.ticketId, ticketId), eq(messages.authorType, "contact")))
      .orderBy(messages.createdAt)
      .limit(5);
    const input = { subject: row.ticket.subject, body: thread.map((m) => m.body).join("\n\n---\n\n"), orgName: row.org.name };

    let result: TriageResult;
    let source: string = this.fallback.source;
    if (this.ai && row.org.settings.aiEnabled) {
      try {
        result = await this.ai.triage(input);
        source = this.ai.source;
      } catch (err) {
        this.log.warn({ err, ticketId }, "AI triage failed, using heuristic fallback");
        result = await this.fallback.triage(input);
      }
    } else {
      result = await this.fallback.triage(input);
    }

    await this.db
      .update(tickets)
      .set({
        category: result.category,
        // Triage only raises priority; it never lowers one a human set.
        priority: rank(result.priority) > rank(row.ticket.priority) ? result.priority : row.ticket.priority,
        aiSummary: result.summary,
        aiSuggestedReply: result.suggested_reply,
        aiSentiment: result.sentiment,
        triageSource: source,
        triagedAt: new Date(),
      })
      .where(eq(tickets.id, ticketId));
    return { ...result, source };
  }
}

const rank = (p: string) => ["low", "normal", "high", "urgent"].indexOf(p);
