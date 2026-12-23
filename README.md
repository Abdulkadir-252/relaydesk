# RelayDesk

**An open-source, multi-tenant helpdesk API with email-in/email-out, role-based access, an audit log, GDPR/KVKK tooling and optional AI ticket triage powered by Claude.**

[![CI](https://github.com/Abdulkadir-252/relaydesk/actions/workflows/ci.yml/badge.svg)](https://github.com/Abdulkadir-252/relaydesk/actions/workflows/ci.yml)
![License: MIT](https://img.shields.io/badge/license-MIT-blue)
![Node](https://img.shields.io/badge/node-%E2%89%A522-339933)
![OpenAPI 3.1](https://img.shields.io/badge/OpenAPI-3.1-6BA539)

**Live demo:** https://relaydesk-ujeg.onrender.com (choose "Try the demo"; free hosting, so the first visit after a quiet spell takes about a minute)

A small business points its support address at RelayDesk. Customer emails and contact-form submissions become tickets; each one is classified, prioritised and summarised automatically; agents reply from a dashboard or the REST API and the customer gets the answer by email, and their reply threads back onto the same ticket.

![Inbox](docs/screenshots/inbox.png)

> **Status:** a portfolio project built to production standards. It is well tested, but it has **not** been independently security-audited or certified for GDPR/KVKK compliance. Review it before you trust it with real customer data.

---

## Features

| Area | What you get |
|---|---|
| **Tickets** | Per-organisation ticket numbers, status/priority/category/assignee, public replies and internal notes, search, filters, pagination, counts for open, urgent and unassigned tickets, CSV download |
| **Saved replies** | Answers the whole team can reuse, inserted into a reply in one click with the customer's first name filled in |
| **Email out** | Acknowledgement, agent replies, assignment notices, invitations, verification and password reset, sent through a **transactional outbox** with retries and exponential backoff. Pluggable providers: **SMTP** (Mailpit locally, or SES/Postmark/Mailgun), **Resend**, or console logging |
| **Email in** | HMAC-signed, replay-protected webhook. `[#42]` tags in the subject thread replies onto the right ticket, and only the ticket's own customer can append to it |
| **Public form** | Contact-form endpoint per organisation with consent capture, a honeypot field and per-IP rate limiting |
| **AI triage** | Category, priority, sentiment, a summary and a suggested first reply. It uses **Claude** (`claude-opus-5-6`, structured outputs) when `ANTHROPIC_API_KEY` is set and falls back to a built-in offline classifier (English + Turkish keywords) when no key is set or the model call fails. PII is redacted before text is sent to the model |
| **Multi-tenancy** | Every query is scoped to the caller's organisation, and tests verify that one tenant cannot read or change another tenant's data |
| **Auth & RBAC** | Argon2id passwords, short-lived JWT access tokens, rotating refresh tokens in an httpOnly cookie with **reuse detection**, email verification, invitations, account lockout. Roles: `owner`, `admin`, `agent` |
| **Audit log** | Logins, failed logins, lockouts, token theft detection, role changes, deletions, exports and erasures, with actor, IP and time |
| **Privacy (GDPR / KVKK)** | Self-service data export and account deletion, admin export/erasure for customers (data-subject requests), per-organisation retention policy with a purge job, deletion of the whole organisation |
| **API** | REST + **OpenAPI 3.1** generated from the same Zod schemas that validate requests. Swagger UI at `/docs`, spec in [`docs/openapi.json`](docs/openapi.json) |
| **Ops** | Dockerfile (non-root, healthcheck), docker-compose with PostgreSQL + Mailpit, `/health` and `/ready` probes, structured logs with secret redaction, graceful shutdown |

## Screenshots

| Ticket with AI triage | Customer email |
|---|---|
| ![Ticket](docs/screenshots/ticket.png) | ![Email](docs/screenshots/email.png) |

| Audit log | Settings (AI + retention) | API docs |
|---|---|---|
| ![Audit](docs/screenshots/audit.png) | ![Settings](docs/screenshots/settings.png) | ![API docs](docs/screenshots/api-docs.png) |

## Architecture

```mermaid
flowchart LR
  C[Customer] -- email --> P[Email provider<br/>inbound parse] -- signed webhook --> API
  C -- contact form --> API
  A[Agent dashboard / API client] -- JWT --> API
  subgraph RelayDesk
    API[Fastify REST API<br/>Zod validation · RBAC · rate limits] --> DB[(PostgreSQL)]
    API -- enqueue in same transaction --> OB[(email_outbox)]
    W[Outbox worker<br/>retries + backoff] --> OB
    API -- async --> T[Triage service]
    T -- redacted text --> CL[Claude API]
    T -. fallback .-> H[Offline classifier]
  end
  W -- SMTP / Resend --> C
```

**Stack:** TypeScript · Node.js 22+ · Fastify 5 · Zod 4 · Drizzle ORM · PostgreSQL (or embedded PGlite for zero-install development) · Anthropic SDK · Nodemailer · Vitest · GitHub Actions · Docker.

Design notes:
- **Transactional outbox.** An email is written in the same database transaction as the change that triggers it, then delivered by a worker (`SELECT … FOR UPDATE SKIP LOCKED`, so you can run several instances). A provider outage delays email; it never loses one and never fails an API request.
- **Triage stays off the request path.** Tickets are created instantly and triaged in the background. Triage only ever *raises* priority, so it never overrides a human's decision.
- **One schema, two drivers.** Production uses `node-postgres`; development and the test suite use PGlite (real Postgres compiled to WebAssembly), so `npm test` needs no database server.

## Quick start

### Option A: no Docker, no database to install (about 1 minute)

```bash
git clone https://github.com/Abdulkadir-252/relaydesk && cd relaydesk
npm ci
cp .env.example .env          # set JWT_SECRET to a long random string
npm run seed                  # demo workspace: demo@relaydesk.local / demo-password-123
npm run dev                   # http://localhost:3000  (API docs at /docs)
```

Emails are printed to the console (`EMAIL_PROVIDER=log`) and data is stored in `.data/`.

### Option B: full stack with Docker (PostgreSQL + Mailpit)

```bash
docker compose up --build
```

- Dashboard: http://localhost:3000 (create a workspace on the sign-up page)
- API docs: http://localhost:3000/docs
- **Mailpit** (catches every outgoing email): http://localhost:8025

### Enable Claude triage (optional)

```bash
# in .env
ANTHROPIC_API_KEY=sk-ant-...     # create one in the Claude Console (https://platform.claude.com)
AI_MODEL=claude-opus-5-6
AI_REDACT_PII=true
```

Without a key everything still works with the offline classifier. Each organisation can turn AI off under **Settings**.

## API overview

All endpoints are under `/api/v1`. Authenticate with `Authorization: Bearer <accessToken>`. The full, typed reference is at `/docs`.

| Method & path | Role | Purpose |
|---|---|---|
| `POST /auth/signup` · `/login` · `/refresh` · `/logout` | public / user | Sessions (refresh-token rotation) |
| `POST /auth/forgot-password` · `/reset-password` · `/verify-email` · `/accept-invite` | public | Email-token flows |
| `GET /me` · `GET /me/export` · `DELETE /me` | user | Profile, data export, account deletion |
| `GET/PATCH/DELETE /org` | admin / owner | Name, AI on/off, retention days, delete organisation |
| `GET /users` · `POST /users/invite` · `PATCH /users/:id` | admin | Team management |
| `GET/POST /tickets` · `GET/PATCH/DELETE /tickets/:id` | agent | Tickets (delete is admin-only) |
| `GET /tickets/stats` · `GET/POST /saved-replies` · `PUT/DELETE /saved-replies/:id` | agent | Inbox counts, saved replies |
| `POST /tickets/:id/messages` · `POST /tickets/:id/triage` | agent | Reply / internal note, re-run triage |
| `GET /audit` | admin | Audit log with filters |
| `POST /privacy/contacts/export` · `/erase` | admin | Customer data-subject requests |
| `POST /public/:orgSlug/tickets` | public | Website contact form |
| `POST /inbound/email` | signed webhook | Inbound email |

Example:

```bash
TOKEN=$(curl -s localhost:3000/api/v1/auth/login -H 'content-type: application/json' \
  -d '{"email":"demo@relaydesk.local","password":"demo-password-123"}' | jq -r .accessToken)

curl -s localhost:3000/api/v1/tickets -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"subject":"Charged twice","body":"Please refund the duplicate payment","contactEmail":"ayse@example.com"}'
```

### Connecting inbound email

Each organisation receives mail at `<org-slug>@<INBOUND_DOMAIN>`. Configure your provider's inbound parsing (Postmark, SendGrid Inbound Parse, Mailgun Routes, Cloudflare Email Workers…) to call a small adapter that posts this JSON to `POST /api/v1/inbound/email`:

```json
{ "from": "customer@example.com", "fromName": "Ayşe", "to": "acme@inbound.example.com",
  "subject": "Re: [#42] Charged twice", "text": "Thanks!", "messageId": "<abc@mail>" }
```

with headers `X-RelayDesk-Timestamp: <unix seconds>` and `X-RelayDesk-Signature: hex(HMAC-SHA256(INBOUND_WEBHOOK_SECRET, "<timestamp>.<raw body>"))`. Requests older than 5 minutes or with a bad signature are rejected.

## Security

| Control | Implementation |
|---|---|
| Password storage | Argon2id (OWASP parameters), 12+ character policy, constant-time responses for unknown accounts |
| Brute force | Per-IP + per-account login rate limit; account lock after 10 failures; global rate limit |
| Sessions | 15-minute JWT (HS256, issuer-checked); refresh tokens are random 256-bit values stored only as SHA-256 hashes, rotated on every use; replaying an old token revokes the whole session family |
| Immediate revocation | Every request re-checks that the user is still active, so deactivating a user or changing their role takes effect at once |
| Account enumeration | Login and forgot-password return identical responses whether or not the account exists |
| One-time tokens | Hashed, single-use, short expiry (30 min reset, 24 h verify, 7 d invite); a password reset signs out every session |
| Input validation | Zod schemas on every body, query and parameter, with size limits; consistent error format that leaks no internals |
| Tenant isolation | `org_id` scoping on every query, covered by tests |
| Headers | Helmet: strict CSP (`default-src 'self'`, no inline script), `frame-ancestors 'none'`, `nosniff`, `no-referrer`, HSTS in production |
| Output encoding | All user content is HTML-escaped in emails; the dashboard builds DOM nodes and never uses `innerHTML` with data |
| Webhooks | HMAC-SHA256 over the raw body with a timestamp (replay window), constant-time comparison |
| Logging | Authorization headers, cookies, passwords and tokens are redacted from logs; email bodies are never logged |
| Prompt injection | Ticket text is passed to the model as delimited, untrusted data; the model output is schema-validated, and it only produces suggestions that an agent reviews |
| Supply chain | `npm audit` of production dependencies runs in CI |

Found a vulnerability? See [SECURITY.md](SECURITY.md).

## Privacy (GDPR / KVKK)

- **Right of access / portability:** `GET /me/export` (staff) and `POST /privacy/contacts/export` (customers) return machine-readable JSON.
- **Right to erasure:** `DELETE /me`, and `POST /privacy/contacts/erase`, which anonymises the customer's tickets and messages, deletes their pending emails and records the erasure in the audit log *without* the erased address.
- **Storage limitation:** set *retention days* per organisation and run `npm run retention` daily (cron or a Kubernetes CronJob). Delivered emails are purged after 30 days.
- **Data minimisation for AI:** with `AI_REDACT_PII=true` (the default), emails, phone numbers, card numbers and IBANs are replaced before text is sent to Claude. AI can be turned off per organisation. Note that `claude-opus-5-6` requires your Anthropic organisation to have 30-day data retention (it is not available under zero data retention). If you need ZDR, set `AI_MODEL=claude-opus-5-5` or turn AI off. List Anthropic as a sub-processor if you enable it.
- **Consent:** the public form requires explicit consent before a ticket is created.

These features help you meet your obligations; they do not make a deployment compliant on their own (you still need a privacy notice, a legal basis, processor agreements and so on).

## Testing

```bash
npm test                 # 61 unit + API tests, no external services needed
npm run test:coverage
npm run typecheck
```

- **Unit:** triage heuristics, PII redaction, Claude adapter (refusals and truncation fall back), email templates (escaping), outbox retry and give-up, Resend provider, config validation, crypto, password policy.
- **API (in-process, real Postgres via PGlite):** signup, verification, login, lockout and rate limits, refresh rotation and reuse detection, password reset, RBAC, tenant isolation, the ticket lifecycle with emails, inbound threading and spoofing, signature tampering, the public form, GDPR export and erasure, retention, security headers, OpenAPI coverage.
- **CI end-to-end:** GitHub Actions also boots the compiled server against a **real PostgreSQL** and **Mailpit**, then checks that the emails actually arrive ([`scripts/smoke.mjs`](scripts/smoke.mjs)), and builds and health-checks the Docker image.

## Configuration

All settings are environment variables, validated at start-up (the app refuses to boot on invalid config). See [`.env.example`](.env.example) for the full list with comments.

## Deploying

Any platform that runs a Docker image and gives you PostgreSQL works (Render, Fly.io, Railway, a VPS with docker compose, Kubernetes). Required: `DATABASE_URL` (PostgreSQL), `JWT_SECRET` (32+ random characters), `APP_URL`, an email provider (`EMAIL_PROVIDER=smtp` or `resend`), and `TRUST_PROXY=true` behind a load balancer. Migrations run automatically on start-up. Schedule `npm run retention` (or `node dist/jobs/retention-cli.js`) daily.

### Deploying to Render

The repository includes a [`render.yaml`](render.yaml) Blueprint for one free web service: in the Render dashboard choose **New → Blueprint**, connect this repository and enter a PostgreSQL link (for example a free Neon database) as `DATABASE_URL`. On start, [`scripts/render-start.mjs`](scripts/render-start.mjs) creates this app's own `relaydesk` database on that server, so several apps can share one PostgreSQL account without sharing tables, then runs the migrations, loads the demo account and starts the server. `JWT_SECRET` is generated for you.

- Emails go to the service logs until you set `EMAIL_PROVIDER=resend` with `RESEND_API_KEY` (or `smtp` with `SMTP_*`).
- Optional: add `ANTHROPIC_API_KEY` to use Claude triage; without it the offline classifier is used.
- On Render's free plan the service sleeps when idle, so the first request after a pause takes about a minute.

## Project layout

```
src/
  app.ts               Fastify setup: security middleware, OpenAPI, routes, workers
  config.ts            Validated environment configuration
  db/                  Drizzle schema, Postgres/PGlite client, migrations runner
  modules/             auth · account (me/org/audit/privacy) · users · tickets · inbound · public
  email/               Providers (SMTP, Resend, log, memory), templates, outbox
  ai/                  Claude triager, offline triager, PII redaction, triage service
  jobs/                Retention purge
public/                Agent dashboard (vanilla JS, CSP-safe)
drizzle/               SQL migrations
tests/                 unit/ and api/ suites
```

## License

[MIT](LICENSE) © 2026 Abdulkadir Mohamed Abdi
