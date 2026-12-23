// RelayDesk agent dashboard: dependency-free, CSP-safe (no inline JS, no innerHTML with data).
const API = "/api/v1";
const root = document.getElementById("app");
let accessToken = null;
let me = null;
let org = null;

// ───────── helpers ─────────
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "value") el.value = v;
    else if (k === "style") el.style.cssText = v; // CSSOM is allowed by the strict CSP; style attributes are not
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
const mount = (...nodes) => root.replaceChildren(...nodes);
const fmt = (d) => new Date(d).toLocaleString();
const badge = (text, cls = text) => h("span", { class: `badge ${cls}` }, text);
let fieldId = 0;
/** A visible label tied to its input, so clicking it and screen readers both work. */
const field = (label, input) => {
  input.id ||= `f${++fieldId}`;
  return [h("label", { for: input.id }, label), input];
};
/** Column headings; an empty one still gets a name for screen readers. */
const headRow = (cols) => h("thead", {}, h("tr", {}, ...cols.map((c) => h("th", { scope: "col" }, c || h("span", { class: "sr" }, "Actions")))));
/** On phones each row becomes a small card, so every cell carries its column name. */
const labelCells = (cols, rows) => { for (const row of rows) [...row.children].forEach((td, i) => cols[i] && td.setAttribute("data-label", cols[i])); return rows; };
/** Save rows as a spreadsheet file. Cells that start like a formula are quoted so Excel cannot run them. */
function downloadCsv(filename, cols, rows) {
  const cell = (v) => { let s = String(v ?? ""); if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?[\d\s().-]+$/.test(s)) s = `'${s}`; return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s; };
  const text = "\uFEFF" + [cols, ...rows].map((row) => row.map(cell).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  h("a", { href: url, download: filename }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const msg = (text, kind = "error") => h("div", { class: `msg ${kind}` }, text);
const query = () => new URLSearchParams(location.hash.split("?")[1] || "");

async function api(path, { method = "GET", body, raw } = {}) {
  const res = await fetch(API + path, {
    method,
    credentials: "same-origin",
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && accessToken && path !== "/auth/refresh") {
    if (await refresh()) return api(path, { method, body, raw });
    accessToken = null;
    go("#/login");
    throw new Error("Session expired");
  }
  if (raw) return res;
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const details = data?.error?.details;
    const extra = Array.isArray(details) && details.length ? `: ${details.map((d) => d.message).join(", ")}` : "";
    throw new Error((data?.error?.message || `Request failed (${res.status})`) + extra);
  }
  return data;
}

async function refresh() {
  // The refresh token lives in an httpOnly cookie the page cannot read.
  const res = await fetch(API + "/auth/refresh", { method: "POST", credentials: "same-origin" });
  if (!res.ok) return false;
  accessToken = (await res.json()).accessToken;
  return true;
}

async function loadSession() {
  me = await api("/me");
  org = await api("/org");
}

function go(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}

function formHandler(fn) {
  return async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const btn = form.querySelector("button[type=submit]");
    form.querySelector(".msg")?.remove();
    btn && (btn.disabled = true);
    try {
      await fn(Object.fromEntries(new FormData(form)), form);
    } catch (err) {
      form.append(msg(err.message));
    } finally {
      btn && (btn.disabled = false);
    }
  };
}

// ───────── public (signed-out) screens ─────────
function authCard(title, sub, form, links) {
  return h("main", { class: "auth" }, h("div", { class: "card" }, h("div", { class: "logo" }, "Relay", h("span", {}, "Desk")), h("h1", {}, title), h("p", { class: "sub" }, sub), form, links && h("div", { class: "links" }, ...links)));
}

let demoAccount; // undefined until asked, null when this server is not a demo
const isDemo = () => Boolean(demoAccount && me?.email === demoAccount.email);
async function loadDemo() {
  if (demoAccount === undefined) demoAccount = await fetch("/demo-account").then((r) => r.json()).then((r) => r.demo ?? null).catch(() => null);
}

async function loginView() {
  await loadDemo();
  const signIn = async (v) => { accessToken = (await api("/auth/login", { method: "POST", body: v })).accessToken; await loadSession(); go("#/tickets"); };
  const demo = demoAccount && h("form", { class: "demo-box", onsubmit: formHandler(() => signIn(demoAccount)) },
    h("button", { type: "submit", class: "secondary full" }, "Try the demo"),
    h("p", { class: "muted" }, "A sample coffee company's support inbox. No sign-up."));
  const form = h(
    "form",
    { onsubmit: formHandler(signIn) },
    field("Email", h("input", { name: "email", type: "email", required: true, autocomplete: "username" })),
    field("Password", h("input", { name: "password", type: "password", required: true, autocomplete: "current-password" })),
    h("button", { type: "submit", class: "full" }, "Sign in"),
  );
  mount(authCard("Welcome back", "Sign in to your support workspace.", h("div", {}, form, demo), [h("a", { href: "#/signup" }, "Create a workspace"), h("a", { href: "#/forgot" }, "Forgot password?")]));
}

function signupView() {
  const form = h(
    "form",
    { onsubmit: formHandler(async (v) => { accessToken = (await api("/auth/signup", { method: "POST", body: v })).accessToken; await loadSession(); go("#/tickets"); }) },
    field("Company name", h("input", { name: "orgName", required: true })),
    field("Your name", h("input", { name: "name", required: true, autocomplete: "name" })),
    field("Work email", h("input", { name: "email", type: "email", required: true, autocomplete: "email" })),
    field("Password (12+ characters)", h("input", { name: "password", type: "password", required: true, minlength: 12, autocomplete: "new-password" })),
    h("button", { type: "submit", class: "full" }, "Create workspace"),
  );
  mount(authCard("Start your helpdesk", "Free and open source. Your data stays in your database.", form, [h("a", { href: "#/login" }, "I already have an account")]));
}

function forgotView() {
  const form = h(
    "form",
    { onsubmit: formHandler(async (v, f) => { const r = await api("/auth/forgot-password", { method: "POST", body: v }); f.append(msg(r.message, "ok")); }) },
    field("Email", h("input", { name: "email", type: "email", required: true })),
    h("button", { type: "submit", class: "full" }, "Send reset link"),
  );
  mount(authCard("Reset your password", "We'll email you a link that's valid for 30 minutes.", form, [h("a", { href: "#/login" }, "Back to sign in")]));
}

function tokenFormView(title, sub, path, fields, after) {
  const token = query().get("token") || "";
  const form = h(
    "form",
    { onsubmit: formHandler(async (v, f) => { const r = await api(path, { method: "POST", body: { ...v, token } }); await after(r, f); }) },
    ...fields,
    h("button", { type: "submit", class: "full" }, title),
  );
  mount(authCard(title, sub, form, [h("a", { href: "#/login" }, "Back to sign in")]));
}

async function verifyEmailView() {
  mount(authCard("Confirming…", "", h("div")));
  try {
    await api("/auth/verify-email", { method: "POST", body: { token: query().get("token") || "" } });
    mount(authCard("Email confirmed", "Thanks — your address is verified.", h("a", { href: "#/tickets" }, "Continue to RelayDesk →")));
  } catch (e) {
    mount(authCard("Link not valid", e.message, h("a", { href: "#/login" }, "Back to sign in")));
  }
}

// ───────── signed-in shell ─────────
function shell(active, title, actions, ...content) {
  const link = (hash, label, key) => h("a", { href: hash, class: active === key ? "active" : "", "aria-current": active === key && "page" }, label);
  const isAdmin = me.role === "owner" || me.role === "admin";
  return h(
    "div",
    { class: "shell" },
    h(
      "nav",
      { class: "side", "aria-label": "Main" },
      h("div", { class: "logo" }, "Relay", h("span", {}, "Desk")),
      link("#/tickets", "Inbox", "tickets"),
      link("#/tickets?assignee=me", "Assigned to me", "mine"),
      link("#/new", "New ticket", "new"),
      link("#/replies", "Saved replies", "replies"),
      link("#/team", "Team", "team"),
      isAdmin && link("#/audit", "Audit log", "audit"),
      isAdmin && link("#/privacy", "Privacy requests", "privacy"),
      link("#/settings", "Settings", "settings"),
      h("div", { class: "spacer" }),
      h("div", { class: "who" }, `${me.name} · ${me.role}`, h("br"), org.name, h("br"), h("a", { href: "#/logout" }, "Sign out")),
    ),
    h("main", { class: "main" }, isDemo() && h("p", { class: "demo-note" }, "This is a shared demo. Try anything, but don't enter real personal details: other visitors see your changes."), h("div", { class: "top" }, h("h1", {}, title), actions || h("span")), ...content),
  );
}

/** Every ticket that matches the current filters, not only the page on screen. */
async function exportTickets(filters) {
  const all = [];
  for (let page = 1; ; page++) {
    const p = new URLSearchParams(filters);
    p.set("page", page);
    p.set("pageSize", 100);
    const r = await api(`/tickets?${p}`);
    all.push(...r.data);
    if (!r.data.length || all.length >= r.meta.total) break;
  }
  downloadCsv("tickets.csv", ["Number", "Subject", "Customer", "Email", "Status", "Priority", "Category", "Channel", "Created", "Updated"], all.map((t) => [t.number, t.subject, t.contact.name, t.contact.email, t.status, t.priority, t.category, t.channel, t.createdAt, t.updatedAt]));
}

async function ticketsView() {
  const q = query();
  const params = new URLSearchParams();
  for (const k of ["status", "priority", "assignee", "q", "page"]) if (q.get(k)) params.set(k, q.get(k));
  const [data, stats] = await Promise.all([api(`/tickets?${params}`), api("/tickets/stats")]);
  const setFilter = (k, v) => { const p = new URLSearchParams(params); v ? p.set(k, v) : p.delete(k); p.delete("page"); go(`#/tickets?${p}`); };
  const select = (k, opts) => h("select", { "aria-label": k[0].toUpperCase() + k.slice(1), onchange: (e) => setFilter(k, e.target.value) }, h("option", { value: "" }, `Any ${k}`), ...opts.map((o) => h("option", { value: o, selected: q.get(k) === o }, o)));
  const filters = h(
    "div",
    { class: "row filters" },
    select("status", ["open", "pending", "resolved", "closed"]),
    select("priority", ["urgent", "high", "normal", "low"]),
    h("select", { "aria-label": "Assignee", onchange: (e) => setFilter("assignee", e.target.value) }, ...[["", "Any assignee"], ["me", "Assigned to me"], ["none", "Unassigned"]].map(([v, label]) => h("option", { value: v, selected: (q.get("assignee") || "") === v }, label))),
    h("input", { type: "search", "aria-label": "Search tickets", placeholder: "Search subject or email…", value: q.get("q") || "", onchange: (e) => setFilter("q", e.target.value) }),
    data.meta.total > 0 && h("button", { class: "secondary small", onclick: async (e) => { e.target.disabled = true; try { await exportTickets(params); } catch (err) { alert(err.message); } finally { e.target.disabled = false; } } }, "Download CSV"),
  );
  const stat = (n, label, hash) => h("a", { class: "stat", href: hash }, h("strong", {}, String(n)), h("span", {}, label));
  const summary = h("div", { class: "stats" },
    stat(stats.open, "open", "#/tickets?status=open"),
    stat(stats.urgent, "urgent", "#/tickets?priority=urgent"),
    stat(stats.unassigned, "unassigned", "#/tickets?assignee=none"),
    stat(stats.resolvedLast7Days, "resolved in 7 days", "#/tickets?status=resolved"),
  );
  const cols = ["#", "Subject", "Customer", "Status", "Priority", "AI category", "Updated"];
  const rows = data.data.map((t) =>
    h(
      "tr",
      { class: "click", onclick: () => go(`#/tickets/${t.id}`) },
      h("td", { class: "num" }, `#${t.number}`),
      h("td", { class: "lead" }, h("a", { class: "row-link", href: `#/tickets/${t.id}` }, h("strong", {}, t.subject)), h("div", { class: "muted" }, t.ai.summary || t.contact.email)),
      h("td", {}, t.contact.name || t.contact.email),
      h("td", {}, badge(t.status)),
      h("td", {}, badge(t.priority)),
      h("td", {}, t.category ? badge(t.category.replace("_", " "), "ai") : ""),
      h("td", { class: "muted" }, fmt(t.updatedAt)),
    ),
  );
  const page = data.meta.page;
  const pages = Math.max(1, Math.ceil(data.meta.total / data.meta.pageSize));
  const pageLink = (n) => { const p = new URLSearchParams(params); p.set("page", n); return `#/tickets?${p}`; };
  mount(
    shell(
      q.get("assignee") === "me" ? "mine" : "tickets",
      q.get("assignee") === "me" ? "Assigned to me" : "Inbox",
      h("button", { onclick: () => go("#/new") }, "New ticket"),
      summary,
      filters,
      h("div", { style: "height:14px" }),
      rows.length
        ? h("table", { class: "stack" }, headRow(cols), h("tbody", {}, ...labelCells(cols, rows)))
        : h("div", { class: "card muted" }, "No tickets match. Customers can email ", h("strong", {}, org.inboundAddress), " or use the public contact form."),
      h("div", { class: "pager muted" }, `${data.meta.total} tickets`, h("span", { class: "row" }, page > 1 && h("a", { href: pageLink(page - 1) }, "← Prev"), `Page ${page} of ${pages}`, page < pages && h("a", { href: pageLink(page + 1) }, "Next →"))),
    ),
  );
}

async function ticketView(id) {
  const [t, team, saved] = await Promise.all([api(`/tickets/${id}`), api("/users/assignable"), api("/saved-replies")]);
  const names = Object.fromEntries(team.data.map((u) => [u.id, u.name]));
  const patch = async (body) => { await api(`/tickets/${id}`, { method: "PATCH", body }); render(); };
  const sel = (key, opts, current, labels = {}) =>
    h("select", { "aria-label": key === "assigneeId" ? "Assignee" : key[0].toUpperCase() + key.slice(1), onchange: (e) => patch({ [key]: e.target.value || null }) }, ...opts.map((o) => h("option", { value: o, selected: (current ?? "") === o }, labels[o] ?? (o || "Unassigned"))));

  const replyBox = h("textarea", { name: "body", required: true, "aria-label": "Reply", placeholder: "Write a reply to the customer…" });
  const firstName = (t.contact.name || "").trim().split(/\s+/)[0] || "there";
  const insertReply = h("select", { class: "insert-reply", "aria-label": "Insert a saved reply", onchange: (e) => {
    const r = saved.data.find((x) => x.id === e.target.value);
    e.target.value = "";
    if (!r) return;
    const text = r.body.replaceAll("{{name}}", firstName);
    replyBox.value = replyBox.value.trim() ? `${replyBox.value.trimEnd()}\n\n${text}` : text;
    replyBox.focus();
  } }, h("option", { value: "" }, "Insert a saved reply"), ...saved.data.map((r) => h("option", { value: r.id }, r.title)));
  const reply = h(
    "form",
    { class: "card", onsubmit: formHandler(async (v) => { await api(`/tickets/${id}/messages`, { method: "POST", body: { body: v.body, internal: v.internal === "on" } }); render(); }) },
    h("div", { class: "row", style: "justify-content:space-between;margin-bottom:10px" }, h("h2", { class: "card-title" }, "Reply"), saved.data.length ? insertReply : h("a", { href: "#/replies" }, "Add saved replies")),
    replyBox,
    h("div", { class: "row", style: "justify-content:space-between;margin-top:10px" }, h("label", { class: "check" }, h("input", { type: "checkbox", name: "internal" }), "Internal note (not emailed)"), h("button", { type: "submit" }, "Send")),
  );

  const thread = t.messages.map((m) =>
    h(
      "div",
      { class: `bubble ${m.authorType === "agent" ? "agent" : ""} ${m.isInternal ? "internal" : ""}` },
      h("div", { class: "meta" }, `${m.authorType === "contact" ? t.contact.name || t.contact.email : names[m.authorUserId] || "Agent"} · ${fmt(m.createdAt)}${m.isInternal ? " · internal note" : ""}`),
      h("div", { class: "body" }, m.body),
    ),
  );

  const ai = h(
    "div",
    { class: "card ai-panel" },
    h("h2", { class: "card-title" }, "AI triage", badge(t.ai.source || "pending", "ai")),
    t.ai.summary ? h("p", { class: "summary" }, t.ai.summary) : h("p", { class: "muted" }, "Not triaged yet."),
    t.ai.sentiment && h("p", { class: "muted" }, `Sentiment: ${t.ai.sentiment}`),
    t.ai.suggestedReply && [h("p", { class: "muted" }, "Suggested first reply"), h("div", { class: "reply" }, t.ai.suggestedReply), h("button", { class: "secondary small", style: "margin-top:8px", onclick: () => { replyBox.value = t.ai.suggestedReply; replyBox.focus(); } }, "Use as draft")],
    h("div", { style: "margin-top:12px" }, h("button", { class: "secondary small", onclick: async (e) => { e.target.disabled = true; await api(`/tickets/${id}/triage`, { method: "POST" }); render(); } }, "Re-run triage")),
  );

  const props = h(
    "div",
    { class: "card" },
    h(
      "div",
      { class: "kv" },
      h("span", { class: "muted" }, "Status"), sel("status", ["open", "pending", "resolved", "closed"], t.status),
      h("span", { class: "muted" }, "Priority"), sel("priority", ["low", "normal", "high", "urgent"], t.priority),
      h("span", { class: "muted" }, "Assignee"), sel("assigneeId", ["", ...team.data.map((u) => u.id)], t.assigneeId, names),
      h("span", { class: "muted" }, "Customer"), h("span", {}, t.contact.name ? `${t.contact.name} <${t.contact.email}>` : t.contact.email),
      h("span", { class: "muted" }, "Channel"), h("span", {}, t.channel),
      h("span", { class: "muted" }, "Created"), h("span", {}, fmt(t.createdAt)),
    ),
  );

  mount(shell("tickets", `#${t.number} · ${t.subject}`, h("a", { href: "#/tickets" }, "← Back to inbox"), h("div", { class: "grid2" }, h("div", { class: "thread" }, ...thread, reply), h("div", { class: "thread" }, props, ai))));
}

function newTicketView() {
  const form = h(
    "form",
    { class: "card", style: "max-width:640px", onsubmit: formHandler(async (v) => { const t = await api("/tickets", { method: "POST", body: { ...v, notifyContact: v.notifyContact === "on" } }); go(`#/tickets/${t.id}`); }) },
    field("Customer email", h("input", { name: "contactEmail", type: "email", required: true })),
    field("Customer name", h("input", { name: "contactName" })),
    field("Subject", h("input", { name: "subject", required: true, maxlength: 200 })),
    field("Message", h("textarea", { name: "body", required: true })),
    h("label", { class: "check" }, h("input", { type: "checkbox", name: "notifyContact", checked: true }), "Email the customer a confirmation"),
    h("button", { type: "submit", style: "margin-top:14px" }, "Create ticket"),
  );
  mount(shell("new", "New ticket", null, form));
}

async function repliesView() {
  const data = await api("/saved-replies");
  const editing = data.data.find((r) => r.id === query().get("edit"));
  const form = h(
    "form",
    { class: "card", style: "max-width:640px;margin-bottom:16px", onsubmit: formHandler(async (v) => { await api(`/saved-replies${editing ? `/${editing.id}` : ""}`, { method: editing ? "PUT" : "POST", body: v }); go("#/replies"); }) },
    h("h2", { class: "card-title" }, editing ? "Edit saved reply" : "New saved reply"),
    field("Title", h("input", { name: "title", required: true, maxlength: 80, value: editing?.title || "" })),
    field("Message", h("textarea", { name: "body", required: true, maxlength: 5000, value: editing?.body || "" })),
    h("p", { class: "muted" }, "Write {{name}} where the customer's first name should go."),
    h("div", { class: "row" }, h("button", { type: "submit" }, editing ? "Save changes" : "Add saved reply"), editing && h("a", { href: "#/replies" }, "Stop editing")),
  );
  const remove = async (r) => { if (!confirm(`Delete "${r.title}"?`)) return; await api(`/saved-replies/${r.id}`, { method: "DELETE" }); go("#/replies"); };
  const list = data.data.map((r) => h("section", { class: "card saved-reply" }, h("h2", { class: "card-title" }, r.title), h("p", { class: "body" }, r.body), h("div", { class: "row" }, h("a", { href: `#/replies?edit=${r.id}` }, "Edit"), h("button", { class: "secondary small", onclick: () => remove(r) }, "Delete"))));
  mount(shell("replies", "Saved replies", null, form, ...(list.length ? list : [h("p", { class: "muted" }, "No saved replies yet. Add the answers your team writes most often.")])));
}

async function teamView() {
  const users = await api("/users");
  const isAdmin = me.role === "owner" || me.role === "admin";
  const invite = isAdmin && h(
    "form",
    { class: "card row", style: "margin-bottom:16px", onsubmit: formHandler(async (v) => { await api("/users/invite", { method: "POST", body: v }); render(); }) },
    h("input", { name: "email", type: "email", "aria-label": "Teammate's email", placeholder: "teammate@company.com", required: true, style: "width:280px" }),
    h("select", { name: "role", "aria-label": "Role", style: "width:auto" }, h("option", { value: "agent" }, "Agent"), me.role === "owner" && h("option", { value: "admin" }, "Admin")),
    h("button", { type: "submit" }, "Send invite"),
  );
  const rows = users.data.map((u) =>
    h(
      "tr",
      {},
      h("td", { class: "lead" }, h("strong", {}, u.name), h("div", { class: "muted" }, u.email)),
      h("td", {}, badge(u.role)),
      h("td", {}, u.invitePending ? badge("invited", "pending") : u.isActive ? badge("active", "resolved") : badge("deactivated", "urgent")),
      h("td", { class: "muted" }, u.lastLoginAt ? fmt(u.lastLoginAt) : "—"),
      h("td", {}, isAdmin && u.id !== me.id && u.role !== "owner" && h("button", { class: "secondary small", onclick: async () => { await api(`/users/${u.id}`, { method: "PATCH", body: { isActive: !u.isActive } }); render(); } }, u.isActive ? "Deactivate" : "Reactivate")),
    ),
  );
  mount(shell("team", "Team", null, invite, h("table", { class: "stack" }, headRow(["Member", "Role", "Status", "Last sign-in", ""]), h("tbody", {}, ...labelCells(["Member", "Role", "Status", "Last sign-in", ""], rows)))));
}

async function auditView() {
  const data = await api("/audit?pageSize=50");
  const rows = data.data.map((e) => h("tr", {}, h("td", { class: "muted" }, fmt(e.createdAt)), h("td", {}, h("code", {}, e.action)), h("td", { class: "muted" }, e.targetType ? `${e.targetType} ${e.targetId?.slice(0, 8)}` : ""), h("td", { class: "muted" }, e.ip || "")));
  mount(shell("audit", "Audit log", h("span", { class: "muted" }, `${data.meta.total} events`), h("table", { class: "stack" }, headRow(["When", "Action", "Target", "IP"]), h("tbody", {}, ...labelCells(["When", "Action", "Target", "IP"], rows)))));
}

function privacyView() {
  const out = h("pre", { class: "card", style: "white-space:pre-wrap;font-size:12px;max-height:360px;overflow:auto;display:none" });
  const form = h(
    "form",
    { class: "card", style: "max-width:640px" },
    h("p", { class: "muted", style: "margin-top:0" }, "Handle data-subject requests (GDPR Art. 15 & 17, KVKK Art. 11) for customers who contacted you."),
    field("Customer email", h("input", { name: "email", type: "email", required: true })),
    h(
      "div",
      { class: "row", style: "margin-top:14px" },
      h("button", { type: "button", class: "secondary", onclick: async (e) => { const v = new FormData(e.target.form); const r = await api("/privacy/contacts/export", { method: "POST", body: { email: v.get("email") } }).catch((err) => ({ error: err.message })); out.style.display = "block"; out.textContent = JSON.stringify(r, null, 2); } }, "Export data"),
      h("button", { type: "button", class: "danger", onclick: async (e) => { const v = new FormData(e.target.form); if (!confirm(`Erase all personal data for ${v.get("email")}? This cannot be undone.`)) return; const r = await api("/privacy/contacts/erase", { method: "POST", body: { email: v.get("email") } }).catch((err) => ({ error: err.message })); out.style.display = "block"; out.textContent = JSON.stringify(r, null, 2); } }, "Erase data"),
    ),
  );
  mount(shell("privacy", "Privacy requests", null, form, h("div", { style: "height:14px" }), out));
}

function settingsView() {
  const isAdmin = me.role === "owner" || me.role === "admin";
  const orgForm = h(
    "form",
    { class: "card", style: "max-width:640px;margin-bottom:16px", onsubmit: formHandler(async (v, f) => { org = await api("/org", { method: "PATCH", body: { name: v.name, aiEnabled: v.aiEnabled === "on", retentionDays: Number(v.retentionDays) } }); f.append(msg("Saved", "ok")); }) },
    h("h2", { class: "card-title" }, "Workspace"),
    field("Name", h("input", { name: "name", value: org.name, disabled: !isAdmin })),
    field("Inbound email address", h("input", { value: org.inboundAddress, readonly: true })),
    field("Public contact form endpoint", h("input", { value: `${location.origin}/api/v1/public/${org.slug}/tickets`, readonly: true })),
    h("label", { class: "check", style: "margin-top:14px" }, h("input", { type: "checkbox", name: "aiEnabled", checked: org.settings.aiEnabled, disabled: !isAdmin }), `Use AI triage (${org.aiProvider === "claude" ? "Claude is configured" : "offline classifier in use — set ANTHROPIC_API_KEY to enable Claude"})`),
    field("Delete closed tickets after (days, 0 = never)", h("input", { name: "retentionDays", type: "number", min: 0, max: 3650, value: org.settings.retentionDays, disabled: !isAdmin })),
    isAdmin && h("button", { type: "submit", style: "margin-top:14px" }, "Save"),
  );
  const mine = h(
    "div",
    { class: "card", style: "max-width:640px" },
    h("h2", { class: "card-title" }, "Your data"),
    h("p", { class: "muted" }, "Download a copy of everything RelayDesk stores about you."),
    h("button", { class: "secondary", onclick: async () => { const res = await api("/me/export", { raw: true }); const blob = await res.blob(); const a = h("a", { href: URL.createObjectURL(blob), download: "relaydesk-my-data.json" }); a.click(); } }, "Export my data"),
  );
  mount(shell("settings", "Settings", null, orgForm, mine));
}

// ───────── router ─────────
const publicRoutes = {
  "#/login": loginView,
  "#/signup": signupView,
  "#/forgot": forgotView,
  "#/reset-password": () =>
    tokenFormView("Choose a new password", "All other sessions will be signed out.", "/auth/reset-password", field("New password (12+ characters)", h("input", { name: "password", type: "password", minlength: 12, required: true, autocomplete: "new-password" })), (_r, f) => {
      f.replaceChildren(msg("Password updated. You can sign in now.", "ok"), h("a", { href: "#/login" }, "Sign in →"));
    }),
  "#/accept-invite": () =>
    tokenFormView("Join your team", "Set your name and password to accept the invitation.", "/auth/accept-invite", [field("Your name", h("input", { name: "name", required: true })), field("Password (12+ characters)", h("input", { name: "password", type: "password", minlength: 12, required: true, autocomplete: "new-password" }))], async (r) => {
      accessToken = r.accessToken;
      await loadSession();
      go("#/tickets");
    }),
  "#/verify-email": verifyEmailView,
};

async function render() {
  const [path] = (location.hash || "#/tickets").split("?");
  try {
    if (publicRoutes[path]) return await publicRoutes[path]();
    if (!accessToken && !(await refresh())) return go("#/login");
    if (!me) await Promise.all([loadSession(), loadDemo()]);
    if (path === "#/logout") {
      await api("/auth/logout", { method: "POST" }).catch(() => {});
      accessToken = me = org = null;
      return go("#/login");
    }
    if (path.startsWith("#/tickets/")) return await ticketView(path.slice("#/tickets/".length));
    const views = { "#/tickets": ticketsView, "#/new": newTicketView, "#/replies": repliesView, "#/team": teamView, "#/audit": auditView, "#/privacy": privacyView, "#/settings": settingsView };
    await (views[path] || ticketsView)();
  } catch (err) {
    mount(h("main", { class: "main" }, h("div", { class: "card" }, h("h1", {}, "Something went wrong"), h("p", {}, err.message), h("a", { href: "#/tickets" }, "Back to inbox"))));
  }
}

window.addEventListener("hashchange", render);
render();
