# Security policy

## Reporting a vulnerability

Please **do not open a public issue** for security problems. Use GitHub's private vulnerability reporting instead: open the repository's **Security** tab and choose **Report a vulnerability**.

Include the steps to reproduce, the affected endpoint or file, and the impact you expect. You should get an acknowledgement within 7 days.

## Scope

RelayDesk is an open-source portfolio project offered as is, under the MIT license. It has not been independently audited. If you deploy it, you are responsible for your own configuration: TLS termination, secret management, database backups, the email provider's DNS records (SPF, DKIM and DMARC) and any legal requirements such as GDPR or KVKK.

## Hardening checklist for deployments

- Generate `JWT_SECRET` and `INBOUND_WEBHOOK_SECRET` with a cryptographically secure random generator and keep them in your platform's secret store.
- Serve only over HTTPS, and set `TRUST_PROXY=true` only when the app runs behind a proxy you control.
- Use a dedicated PostgreSQL user with access only to the RelayDesk database.
- Keep `AI_REDACT_PII=true` unless you have a data-processing agreement that covers sending raw ticket text to your AI provider.
- Schedule the retention job, and set a retention period for each organisation.
