export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const paragraphs = (text: string) =>
  escapeHtml(text)
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 14px">${p.replace(/\n/g, "<br>")}</p>`)
    .join("");

function layout(title: string, bodyHtml: string, footer: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;background:#f4f5f7;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1f2933">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 12px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:10px;border:1px solid #e4e7eb">
<tr><td style="padding:20px 28px;border-bottom:1px solid #e4e7eb;font-weight:700;font-size:16px;color:#0b5cad">RelayDesk</td></tr>
<tr><td style="padding:28px;font-size:15px;line-height:1.55">${bodyHtml}</td></tr>
<tr><td style="padding:16px 28px;border-top:1px solid #e4e7eb;font-size:12px;color:#7b8794">${escapeHtml(footer)}</td></tr>
</table></td></tr></table></body></html>`;
}

const button = (href: string, label: string) =>
  `<p style="margin:22px 0"><a href="${escapeHtml(href)}" style="background:#0b5cad;color:#fff;text-decoration:none;padding:11px 18px;border-radius:6px;display:inline-block;font-weight:600">${escapeHtml(label)}</a></p>`;

export function verifyEmailTemplate(p: { name: string; link: string }): RenderedEmail {
  const subject = "Confirm your email address";
  return {
    subject,
    html: layout(
      subject,
      `<p>Hi ${escapeHtml(p.name)},</p><p>Please confirm your email address to finish setting up your RelayDesk workspace.</p>${button(p.link, "Confirm email")}<p style="color:#7b8794;font-size:13px">This link expires in 24 hours.</p>`,
      "You received this because someone signed up with this address. If it wasn't you, ignore this email.",
    ),
    text: `Hi ${p.name},\n\nConfirm your email address: ${p.link}\n\nThis link expires in 24 hours.`,
  };
}

export function passwordResetTemplate(p: { name: string; link: string }): RenderedEmail {
  const subject = "Reset your RelayDesk password";
  return {
    subject,
    html: layout(
      subject,
      `<p>Hi ${escapeHtml(p.name)},</p><p>We received a request to reset your password.</p>${button(p.link, "Choose a new password")}<p style="color:#7b8794;font-size:13px">This link expires in 30 minutes and can be used once. All your active sessions will be signed out.</p>`,
      "If you did not request a password reset, you can safely ignore this email.",
    ),
    text: `Hi ${p.name},\n\nReset your password: ${p.link}\n\nThis link expires in 30 minutes. If you did not request this, ignore this email.`,
  };
}

export function inviteTemplate(p: { orgName: string; inviterName: string; role: string; link: string }): RenderedEmail {
  const subject = `${p.inviterName} invited you to ${p.orgName} on RelayDesk`;
  return {
    subject,
    html: layout(
      subject,
      `<p>${escapeHtml(p.inviterName)} invited you to join <strong>${escapeHtml(p.orgName)}</strong> as <strong>${escapeHtml(p.role)}</strong>.</p>${button(p.link, "Accept invitation")}<p style="color:#7b8794;font-size:13px">This invitation expires in 7 days.</p>`,
      "If you weren't expecting this invitation, you can ignore this email.",
    ),
    text: `${p.inviterName} invited you to join ${p.orgName} as ${p.role}.\n\nAccept: ${p.link}\n\nThis invitation expires in 7 days.`,
  };
}

export function ticketReceivedTemplate(p: { orgName: string; contactName: string; number: number; subject: string }): RenderedEmail {
  const subject = `[#${p.number}] We received your request: ${p.subject}`;
  return {
    subject,
    html: layout(
      subject,
      `<p>Hi ${escapeHtml(p.contactName)},</p><p>Thanks for contacting ${escapeHtml(p.orgName)}. Your request <strong>#${p.number}</strong> has been received and our team will get back to you soon.</p><p>You can reply to this email to add more information.</p>`,
      `Please keep [#${p.number}] in the subject line when replying.`,
    ),
    text: `Hi ${p.contactName},\n\nThanks for contacting ${p.orgName}. Your request #${p.number} has been received. Reply to this email to add more information.`,
  };
}

export function agentReplyTemplate(p: { orgName: string; agentName: string; number: number; subject: string; body: string }): RenderedEmail {
  const subject = `Re: [#${p.number}] ${p.subject}`;
  return {
    subject,
    html: layout(
      subject,
      `${paragraphs(p.body)}<p style="margin-top:22px;color:#52606d">— ${escapeHtml(p.agentName)}, ${escapeHtml(p.orgName)}</p>`,
      `Reply to this email to continue the conversation. Reference: [#${p.number}]`,
    ),
    text: `${p.body}\n\n— ${p.agentName}, ${p.orgName}\n\nReference: [#${p.number}]`,
  };
}

export function ticketAssignedTemplate(p: { agentName: string; number: number; subject: string; link: string }): RenderedEmail {
  const subject = `Ticket #${p.number} was assigned to you`;
  return {
    subject,
    html: layout(
      subject,
      `<p>Hi ${escapeHtml(p.agentName)},</p><p>Ticket <strong>#${p.number}: ${escapeHtml(p.subject)}</strong> is now assigned to you.</p>${button(p.link, "Open ticket")}`,
      "You receive assignment notifications as a RelayDesk agent.",
    ),
    text: `Hi ${p.agentName},\n\nTicket #${p.number}: ${p.subject} is now assigned to you.\n${p.link}`,
  };
}
