import { cookies } from "next/headers";
import { cache } from "react";
import { ACTIVE_ORGANIZATION_COOKIE, selectActiveOrganization } from "./active-organization";
import { createSupabaseServerClient } from "./supabase/server";
import type { OrganizationRole } from "./domain";

export type PortalOrganization = {
  id: string;
  name: string;
  defaultRecipient: string;
  role: OrganizationRole;
};

export type PortalSession = {
  userId: string;
  organizationId: string;
  name: string;
  email: string;
  company: string;
  defaultRecipient: string;
  role: OrganizationRole;
  mustChangePassword: boolean;
  organizations: PortalOrganization[];
};

type AccountSnapshot = { name: string; mustChangePassword: boolean; organizations: PortalOrganization[] };
const SESSION_CACHE_FRESH_MS = 15_000;
const SESSION_CACHE_STALE_MS = 60_000;
const portalSessionCache = new Map<string, { freshUntil: number; staleUntil: number; value: AccountSnapshot }>();

export function clearPortalSessionCache(userId?: string) {
  if (userId) portalSessionCache.delete(userId);
  else portalSessionCache.clear();
}

export const getCurrentPortalSession = cache(async function getCurrentPortalSession(): Promise<PortalSession | null> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) return null;

  const { data: claimsResult, error: claimsError } = await supabase.auth.getClaims();
  const userId = typeof claimsResult?.claims?.sub === "string" ? claimsResult.claims.sub : "";
  const email = typeof claimsResult?.claims?.email === "string" ? claimsResult.claims.email : "";
  if (claimsError || !userId || !email) return null;
  const preferredId = (await cookies()).get(ACTIVE_ORGANIZATION_COOKIE)?.value;
  const now = Date.now();
  const cached = portalSessionCache.get(userId);
  // An unknown preference may be an organization created on another server
  // instance, so it is checked against the database rather than the cache.
  const cacheKnowsPreference = !preferredId || cached?.value.organizations.some((organization) => organization.id === preferredId);
  if (cached && cached.freshUntil > now && cacheKnowsPreference) return toPortalSession(userId, email, cached.value, preferredId);

  const loadMemberships = () => supabase
    .from("organization_members")
    .select("organization_id,role,profile:profiles!organization_members_user_id_fkey(display_name,must_change_password),organization:organizations!organization_members_organization_id_fkey(name,default_recipient)")
    .eq("user_id", userId)
    .eq("active", true)
    .order("created_at")
    .order("organization_id")
    .abortSignal(AbortSignal.timeout(5_000));
  let membershipsResult = await loadMemberships();
  if (membershipsResult.error) membershipsResult = await loadMemberships();
  const { data: memberships, error: membershipsError } = membershipsResult;
  if (membershipsError) {
    if (cached && cached.staleUntil > now && cacheKnowsPreference) return toPortalSession(userId, email, cached.value, preferredId);
    throw new Error("portal_session_unavailable");
  }
  const profile = memberships[0]?.profile;
  if (!profile) {
    portalSessionCache.delete(userId);
    return null;
  }

  const value: AccountSnapshot = {
    name: profile.display_name,
    mustChangePassword: profile.must_change_password,
    organizations: memberships.flatMap((membership) => membership.organization ? [{
      id: membership.organization_id,
      name: membership.organization.name,
      defaultRecipient: membership.organization.default_recipient,
      role: membership.role as OrganizationRole,
    }] : []),
  };
  // A pending password change must clear on every server instance as soon as it
  // is completed, so that state is always read from the database.
  if (value.mustChangePassword) portalSessionCache.delete(userId);
  else portalSessionCache.set(userId, {
    freshUntil: now + SESSION_CACHE_FRESH_MS,
    staleUntil: now + SESSION_CACHE_STALE_MS,
    value,
  });
  return toPortalSession(userId, email, value, preferredId);
});

function toPortalSession(userId: string, email: string, account: AccountSnapshot, preferredId?: string): PortalSession | null {
  const active = selectActiveOrganization(account.organizations, preferredId);
  if (!active) return null;
  return {
    userId,
    email,
    name: account.name,
    mustChangePassword: account.mustChangePassword,
    organizationId: active.id,
    company: active.name,
    defaultRecipient: active.defaultRecipient,
    role: active.role,
    organizations: account.organizations,
  };
}

export async function requirePortalSession(): Promise<PortalSession> {
  const session = await getCurrentPortalSession();
  if (!session) throw new Error("unauthorized");
  return session;
}
