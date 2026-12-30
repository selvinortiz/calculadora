import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { ACTIVE_ORGANIZATION_COOKIE, activeOrganizationCookieOptions } from "@/lib/active-organization";
import { clearPortalSessionCache, getCurrentPortalSession } from "@/lib/current-portal-session";
import { isRecord, isSameOrigin, PASSWORD_CHANGE_REQUIRED_MESSAGE } from "@/lib/mutation-response";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return jsonError("Solicitud no permitida.", 403);
  const session = await getCurrentPortalSession();
  const admin = createSupabaseAdminClient();
  if (!admin) return jsonError("El servicio no está disponible.", 503);
  if (!session) return jsonError("Inicia sesión nuevamente.", 401);
  if (session.mustChangePassword) return jsonError(PASSWORD_CHANGE_REQUIRED_MESSAGE, 403);
  if (session.role !== "owner") return jsonError("Solo un propietario puede crear organizaciones.", 403);

  let body: unknown;
  try { body = await request.json(); } catch { return jsonError("Datos inválidos.", 400); }
  if (!isRecord(body)) return jsonError("Datos inválidos.", 400);
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const defaultRecipient = typeof body.defaultRecipient === "string" ? body.defaultRecipient.trim() : "";
  const prefixInput = isRecord(body.prefixes) ? body.prefixes : {};
  if (!name || name.length > 100 || defaultRecipient.length > 80) return jsonError("Revisa los datos de la organización.", 400);
  const prefixes: Record<string, string> = {};
  for (const kind of ["financing", "receipt", "adjustment"]) {
    const value = prefixInput[kind];
    if (typeof value !== "string" || !/^[A-Z0-9]{1,12}$/.test(value)) return jsonError("Los prefijos usan de 1 a 12 letras mayúsculas o números.", 400);
    prefixes[kind] = value;
  }
  if (new Set(Object.values(prefixes)).size !== 3) return jsonError("Cada tipo de documento necesita un prefijo distinto.", 400);

  const { data, error } = await admin.rpc("server_create_organization", {
    actor_id: session.userId,
    target_name: name,
    target_default_recipient: defaultRecipient,
    target_prefixes: prefixes,
  });
  if (error?.message.includes("duplicate_organization_name")) return jsonError("Ya tienes una organización con ese nombre.", 409);
  if (error?.code === "42501") return jsonError("Solo un propietario puede crear organizaciones.", 403);
  const organizationId = (data as { id?: string } | null)?.id;
  if (error || !organizationId) return jsonError("No fue posible crear la organización.", 503);

  clearPortalSessionCache(session.userId);
  const response = NextResponse.json({ ok: true, id: organizationId }, { status: 201, headers: { "Cache-Control": "no-store" } });
  response.cookies.set(ACTIVE_ORGANIZATION_COOKIE, organizationId, activeOrganizationCookieOptions);
  return response;
}

function jsonError(message: string, status: number) { return NextResponse.json({ ok: false, message }, { status, headers: { "Cache-Control": "no-store" } }); }
