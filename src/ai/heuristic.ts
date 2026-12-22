import type { TriageInput, TriageResult, Triager } from "./types.js";

const RULES: Array<{ category: TriageResult["category"]; words: RegExp }> = [
  { category: "billing", words: /\b(invoice|refund|charge[ds]?|billing|payment|paid|subscription|price|receipt|fatura|ödeme|iade)\b/i },
  { category: "bug", words: /\b(error|bug|outage|down|downtime|crash(es|ed)?|broken|not working|doesn'?t work|fails?|exception|500|hata|çalışmıyor)\b/i },
  { category: "account", words: /\b(password|login|log in|sign in|locked|2fa|account|email change|şifre|giriş)\b/i },
  { category: "feature_request", words: /\b(feature|would be (nice|great)|could you add|suggestion|roadmap|request)\b/i },
  { category: "how_to", words: /\b(how (do|can|to)|where (is|can)|is it possible|nasıl)\b/i },
];

const URGENT = /\b(urgent|asap|immediately|down|outage|production|all users|data loss|security|breach|acil)\b/i;
const HIGH = /\b(can'?t|cannot|unable|blocked|charged twice|double charge|locked out)\b/i;
const ANGRY = /\b(unacceptable|ridiculous|terrible|worst|furious|scam|lawyer|!!+)/i;
const NEGATIVE = /\b(disappointed|frustrated|annoyed|problem|issue|again)\b/i;
const POSITIVE = /\b(thanks|thank you|great|love|awesome|appreciate)\b/i;

const REPLIES: Record<TriageResult["category"], string> = {
  billing: "Thanks for reaching out about your billing question. I'm looking into your account now and will follow up shortly with the details.",
  bug: "Thanks for reporting this, and sorry for the trouble. Could you share the steps that lead to the problem and any error message you see? We're investigating.",
  account: "Thanks for contacting us. For your security, we'll help you regain access step by step — could you confirm the email address on the account?",
  feature_request: "Thank you for the suggestion! I've shared it with our product team. We'll let you know if it makes it onto the roadmap.",
  how_to: "Great question — happy to help. Here are the steps to get this done:",
  other: "Thanks for getting in touch. We've received your message and will get back to you shortly.",
};

/** Deterministic, offline triage so the product works with no AI provider configured. */
export class HeuristicTriager implements Triager {
  readonly source = "heuristic" as const;

  async triage({ subject, body }: TriageInput): Promise<TriageResult> {
    const text = `${subject}\n${body}`;
    const category = RULES.find((r) => r.words.test(text))?.category ?? "other";
    const priority: TriageResult["priority"] = URGENT.test(text)
      ? "urgent"
      : HIGH.test(text)
        ? "high"
        : category === "feature_request" || category === "how_to"
          ? "low"
          : "normal";
    const sentiment: TriageResult["sentiment"] = ANGRY.test(text)
      ? "angry"
      : NEGATIVE.test(text)
        ? "negative"
        : POSITIVE.test(text)
          ? "positive"
          : "neutral";
    const firstSentence = body.replace(/\s+/g, " ").replace(/^(hi|hello|hey|dear|merhaba)\b[^,.!]*[,.!]\s*/i, "").trim().split(/(?<=[.!?])\s/)[0] ?? "";
    const summary = `${subject.trim()}${firstSentence ? ` — ${firstSentence.slice(0, 200)}` : ""}`;
    return { category, priority, sentiment, summary, suggested_reply: REPLIES[category] };
  }
}
