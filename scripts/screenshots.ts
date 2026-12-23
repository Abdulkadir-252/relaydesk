/**
 * Regenerates the README screenshots. Uses your installed Chrome (no browser download):
 *   npm run seed && npx tsx scripts/screenshots.ts
 */
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { agentReplyTemplate } from "../src/email/templates.js";

const PORT = 3456;
const cfg = loadConfig({
  ...process.env,
  NODE_ENV: "development",
  LOG_LEVEL: "silent",
  PORT: String(PORT),
  APP_URL: `http://localhost:${PORT}`,
  JWT_SECRET: "screenshot-secret-screenshot-secret-0",
  EMAIL_PROVIDER: "log",
});
const app = await buildApp(cfg);
await app.listen({ port: PORT, host: "127.0.0.1" });
mkdirSync("docs/screenshots", { recursive: true });

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? "chrome" });
const page = await browser.newPage({ viewport: { width: 1360, height: 820 }, deviceScaleFactor: 1 });
const errors: string[] = [];
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
const shot = (name: string) => page.screenshot({ path: `docs/screenshots/${name}.png` });
const base = `http://localhost:${PORT}`;

await page.goto(`${base}/#/login`);
await page.waitForSelector("input[name=email]");
await shot("login");
await page.fill("input[name=email]", "demo@relaydesk.local");
await page.fill("input[name=password]", "demo-password-123");
await page.click("button[type=submit]");
await page.waitForSelector("table");
await shot("inbox");

await page.click("text=Charged twice for my subscription");
await page.waitForSelector(".ai-panel");
await shot("ticket");

await page.goto(`${base}/#/team`);
await page.waitForSelector("table");
await page.goto(`${base}/#/audit`);
await page.waitForSelector("table");
await shot("audit");
await page.goto(`${base}/#/settings`);
await page.waitForSelector("input[name=retentionDays]");
await shot("settings");

// Swagger UI injects its own inline styles; only the dashboard must be CSP-clean.
const dashboardErrors = [...errors];
await page.goto(`${base}/docs`);
await page.waitForSelector(".opblock-tag", { timeout: 15_000 });
await shot("api-docs");

const email = agentReplyTemplate({
  orgName: "Bosphorus Coffee Co.",
  agentName: "Can Yılmaz",
  number: 1,
  subject: "Charged twice for my subscription",
  body: "Hi Ayşe, sorry about that!\n\nI can see the duplicate charge and have started the refund — you'll see it within 3–5 business days.",
});
await page.setViewportSize({ width: 760, height: 560 });
await page.goto("about:blank");
await page.setContent(email.html);
await shot("email");

await browser.close();
await app.close();
if (dashboardErrors.length) {
  console.error("Dashboard console errors:\n" + dashboardErrors.join("\n"));
  process.exit(1);
}
console.log("screenshots written to docs/screenshots/");
