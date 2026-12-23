import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addMember, auth, makeApp, signup, type TestCtx } from "../helpers.js";

let ctx: TestCtx;
let owner: Awaited<ReturnType<typeof signup>>;
let other: Awaited<ReturnType<typeof signup>>;
beforeAll(async () => {
  ctx = await makeApp();
  owner = await signup(ctx.app);
  other = await signup(ctx.app);
});
afterAll(async () => {
  await ctx.app.close();
});

const call = (token: string, method: "GET" | "POST" | "PUT" | "DELETE", path = "", payload?: Record<string, unknown>) =>
  ctx.app.inject({ method, url: `/api/v1/saved-replies${path}`, headers: auth(token), ...(payload ? { payload } : {}) });

describe("saved replies", () => {
  it("lets any team member add, change and delete them", async () => {
    const agent = await addMember(ctx, owner.accessToken, "agent", "agent@acme.test");
    const made = await call(agent.accessToken, "POST", "", { title: "Refund started", body: "Hi {{name}}, it's on its way." });
    expect(made.statusCode).toBe(201);
    const { id } = made.json() as { id: string };

    expect((await call(owner.accessToken, "PUT", `/${id}`, { title: "Refund sent", body: "Hi {{name}}, done." })).json()).toMatchObject({ title: "Refund sent", body: "Hi {{name}}, done." });
    expect((await call(owner.accessToken, "GET")).json().data).toHaveLength(1);
    expect((await call(agent.accessToken, "DELETE", `/${id}`)).statusCode).toBe(204);
    expect((await call(owner.accessToken, "GET")).json().data).toHaveLength(0);
  });

  it("refuses duplicate titles and empty text", async () => {
    await call(owner.accessToken, "POST", "", { title: "Hours", body: "We're open 9 to 6." });
    const second = (await call(owner.accessToken, "POST", "", { title: "Address", body: "Tunalı Hilmi 12" })).json() as { id: string };
    expect((await call(owner.accessToken, "POST", "", { title: "Hours", body: "Again" })).statusCode).toBe(409);
    expect((await call(owner.accessToken, "PUT", `/${second.id}`, { title: "Hours", body: "Again" })).statusCode).toBe(409);
    expect((await call(owner.accessToken, "PUT", `/${second.id}`, { title: "Address", body: "Same title is fine" })).statusCode).toBe(200);
    expect((await call(owner.accessToken, "POST", "", { title: "Blank", body: "   " })).statusCode).toBe(400);
  });

  it("keeps them private to the organisation and to signed-in users", async () => {
    const [mine] = (await call(owner.accessToken, "GET")).json().data as Array<{ id: string }>;
    expect((await call(other.accessToken, "GET")).json().data).toHaveLength(0);
    expect((await call(other.accessToken, "PUT", `/${mine!.id}`, { title: "x", body: "y" })).statusCode).toBe(404);
    expect((await call(other.accessToken, "DELETE", `/${mine!.id}`)).statusCode).toBe(404);
    expect((await ctx.app.inject({ method: "GET", url: "/api/v1/saved-replies" })).statusCode).toBe(401);
  });
});

describe("inbox counts", () => {
  it("counts only this organisation's tickets", async () => {
    const make = (priority: string) => ctx.app.inject({ method: "POST", url: "/api/v1/tickets", headers: auth(owner.accessToken), payload: { subject: "Help", body: "Please help", contactEmail: "c@customer.test", priority } });
    const first = (await make("urgent")).json() as { id: string };
    await make("low");
    await ctx.app.deps.triage.drain();
    const stats = async (t: string) => (await ctx.app.inject({ method: "GET", url: "/api/v1/tickets/stats", headers: auth(t) })).json();
    expect(await stats(owner.accessToken)).toMatchObject({ open: 2, unassigned: 2, resolvedLast7Days: 0 });
    await ctx.app.inject({ method: "PATCH", url: `/api/v1/tickets/${first.id}`, headers: auth(owner.accessToken), payload: { status: "resolved" } });
    expect(await stats(owner.accessToken)).toMatchObject({ open: 1, unassigned: 1, resolvedLast7Days: 1 });
    expect(await stats(other.accessToken)).toEqual({ open: 0, urgent: 0, unassigned: 0, resolvedLast7Days: 0 });
  });
});
