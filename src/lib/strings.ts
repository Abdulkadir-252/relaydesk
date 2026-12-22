export function slugify(input: string): string {
  return input
    .replace(/ı/g, "i")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** "[#42]" tag used to thread email replies back to a ticket. */
export const ticketTag = (n: number) => `[#${n}]`;

export function parseTicketTag(subject: string): number | undefined {
  const m = /\[#(\d{1,9})\]/.exec(subject);
  return m ? Number(m[1]) : undefined;
}

/** Strip quoted history from an email reply so threads stay readable. */
export function stripQuotedReply(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (const line of lines) {
    if (/^On .+wrote:\s*$/.test(line) || /^-{2,}\s*Original Message/i.test(line)) break;
    if (line.startsWith(">")) continue;
    out.push(line);
  }
  return out.join("\n").trim();
}
