import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ cookie: undefined as string | undefined, rows: [] as unknown[], queries: 0 }));
vi.mock("react", async (original) => ({ ...await original<typeof import("react")>(), cache: <T,>(value: T) => value }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => state.cookie ? { value: state.cookie } : undefined }) }));
vi.mock("./supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    auth: { getClaims: async () => ({ data: { claims: { sub: "user", email: "owner@example.test" } }, error: null }) },
    from: () => {
      const query = { select: () => query, eq: () => query, order: () => query, abortSignal: async () => { state.queries += 1; return { data: state.rows, error: null }; } };
      return query;
    },
  }),
}));

import { clearPortalSessionCache, getCurrentPortalSession } from "./current-portal-session";

function membership(id: string, role = "owner", mustChangePassword = false) {
  return { organization_id: id, role, profile: { display_name: "Ana", must_change_password: mustChangePassword }, organization: { name: `Org ${id}`, default_recipient: "Ana" } };
}

describe("getCurrentPortalSession", () => {
  beforeEach(() => {
    clearPortalSessionCache();
    state.cookie = undefined;
    state.queries = 0;
    state.rows = [membership("first"), membership("second")];
  });

  it("uses the oldest organization until one is chosen", async () => {
    expect(await getCurrentPortalSession()).toMatchObject({ organizationId: "first", organizations: [{ id: "first" }, { id: "second" }] });
  });

  it("switches at once even while the account is cached", async () => {
    await getCurrentPortalSession();
    state.cookie = "second";
    expect(await getCurrentPortalSession()).toMatchObject({ organizationId: "second", company: "Org second" });
    expect(state.queries).toBe(1);
  });

  it("finds an organization created after the account was cached", async () => {
    await getCurrentPortalSession();
    state.rows.push(membership("third"));
    state.cookie = "third";
    expect((await getCurrentPortalSession())?.organizationId).toBe("third");
  });

  it("never grants an organization the user does not belong to", async () => {
    state.cookie = "someone-elses";
    expect((await getCurrentPortalSession())?.organizationId).toBe("first");
  });

  it("does not cache a pending password change", async () => {
    state.rows = [membership("first", "operator", true)];
    await getCurrentPortalSession();
    state.rows = [membership("first", "operator", false)];
    expect((await getCurrentPortalSession())?.mustChangePassword).toBe(false);
  });

  it("has no session without an active membership", async () => {
    state.rows = [];
    expect(await getCurrentPortalSession()).toBeNull();
  });
});
