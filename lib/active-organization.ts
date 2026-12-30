export const ACTIVE_ORGANIZATION_COOKIE = "calculacuota-organization";
export const ORGANIZATION_HEADER = "x-organization-id";
export const ORGANIZATION_CHANGED_MESSAGE = "Cambiaste de organización en otra pestaña. Recarga la página antes de continuar.";

export const activeOrganizationCookieOptions = {
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV === "production",
  path: "/",
  maxAge: 60 * 60 * 24 * 365,
} as const;

/** The remembered organization, or the oldest membership when it no longer applies. */
export function selectActiveOrganization<Organization extends { id: string }>(
  organizations: Organization[],
  preferredId?: string,
): Organization | null {
  return organizations.find((organization) => organization.id === preferredId) ?? organizations[0] ?? null;
}

/**
 * True when the page that sent the request was showing another organization, or
 * did not say which one. Every write must be checked: the active organization is
 * shared by all tabs, so a tab opened earlier may still show the previous one.
 */
export function isForAnotherOrganization(request: Request, session: { organizationId: string }) {
  return request.headers.get(ORGANIZATION_HEADER) !== session.organizationId;
}

/** Headers for a browser request, naming the organization shown on this page. */
export function organizationRequestHeaders(): Record<string, string> {
  return {
    "Content-Type": "application/json",
    [ORGANIZATION_HEADER]: document.documentElement.dataset.organizationId || "",
  };
}
