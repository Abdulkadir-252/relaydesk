import { z } from "zod";

export const CATEGORIES = ["billing", "bug", "account", "feature_request", "how_to", "other"] as const;

export const TriageResultSchema = z.object({
  category: z.enum(CATEGORIES),
  priority: z.enum(["low", "normal", "high", "urgent"]),
  sentiment: z.enum(["positive", "neutral", "negative", "angry"]),
  summary: z.string().describe("One or two sentences describing the customer's problem."),
  suggested_reply: z.string().describe("A short, polite first reply an agent could send after reviewing it."),
});

export type TriageResult = z.infer<typeof TriageResultSchema>;

export interface TriageInput {
  subject: string;
  body: string;
  orgName: string;
}

export interface Triager {
  readonly source: "claude" | "heuristic";
  triage(input: TriageInput): Promise<TriageResult>;
}
