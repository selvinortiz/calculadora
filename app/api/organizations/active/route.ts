import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { ACTIVE_ORGANIZATION_COOKIE, activeOrganizationCookieOptions } from "@/lib/active-organization";
import { getCurrentPortalSession } from "@/lib/current-portal-session";
import { isRecord, isSameOrigin, PASSWORD_CHANGE_REQUIRED_MESSAGE } from "@/lib/mutation-response";

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return jsonError("Solicitud no permitida.", 403);
  const session = await getCurrentPortalSession();
  if (!session) return jsonError("Inicia sesión nuevamente.", 401);
  if (session.mustChangePassword) return jsonError(PASSWORD_CHANGE_REQUIRED_MESSAGE, 403);

  let body: unknown;
  try { body = await request.json(); } catch { return jsonError("Datos inválidos.", 400); }
  const organizationId = isRecord(body) ? body.organizationId : null;
  const organization = session.organizations.find((item) => item.id === organizationId);
  if (!organization) return jsonError("No tienes acceso a esa organización.", 403);

  const response = NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  response.cookies.set(ACTIVE_ORGANIZATION_COOKIE, organization.id, activeOrganizationCookieOptions);
  return response;
}

function jsonError(message: string, status: number) { return NextResponse.json({ ok: false, message }, { status, headers: { "Cache-Control": "no-store" } }); }
