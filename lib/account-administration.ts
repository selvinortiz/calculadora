import "server-only";

import { randomBytes } from "node:crypto";
import { isForAnotherOrganization, ORGANIZATION_CHANGED_MESSAGE } from "./active-organization";
import { getCurrentPortalSession } from "./current-portal-session";
import { PASSWORD_CHANGE_REQUIRED_MESSAGE } from "./mutation-response";
import { createSupabaseAdminClient } from "./supabase/admin";
import { createSupabaseServerClient } from "./supabase/server";

const WORDS = [
  "Alba", "Bosque", "Cacao", "Dalia", "Faro", "Jade", "Lago", "Maiz",
  "Nube", "Olivo", "Pino", "Quetzal", "Rio", "Sol", "Tierra", "Valle",
] as const;

export function generateTemporaryPassphrase(): string {
  const bytes = randomBytes(2);
  const first = WORDS[bytes[0] % WORDS.length];
  const second = WORDS[bytes[1] % WORDS.length];
  const secret = randomBytes(12).toString("base64url");
  return `${first}-${second}-${secret}`;
}

export async function requireOwnerContext(request: Request) {
  const supabase = await createSupabaseServerClient();
  const admin = createSupabaseAdminClient();
  if (!supabase || !admin) return { error: "unavailable" as const };

  const session = await getCurrentPortalSession();
  if (!session) return { error: "unauthorized" as const };
  // The session may be cached for a few seconds; access changes re-check the role.
  const { data: membership } = await supabase
    .from("organization_members")
    .select("organization_id,role,active,profile:profiles!organization_members_user_id_fkey(must_change_password)")
    .eq("user_id", session.userId)
    .eq("organization_id", session.organizationId)
    .eq("active", true)
    .maybeSingle();
  if (!membership || membership.role !== "owner") return { error: "forbidden" as const };
  if (membership.profile?.must_change_password !== false) return { error: "password_change_required" as const };
  if (isForAnotherOrganization(request, session)) return { error: "organization_changed" as const };

  return { supabase, admin, user: { id: session.userId }, organizationId: membership.organization_id };
}

export function ownerContextError(error: "unavailable" | "unauthorized" | "forbidden" | "password_change_required" | "organization_changed") {
  if (error === "unavailable") return { message: "El servicio no está disponible.", status: 503 };
  if (error === "unauthorized") return { message: "Inicia sesión nuevamente.", status: 401 };
  if (error === "password_change_required") return { message: PASSWORD_CHANGE_REQUIRED_MESSAGE, status: 403 };
  if (error === "organization_changed") return { message: ORGANIZATION_CHANGED_MESSAGE, status: 409 };
  return { message: "Solo el propietario puede administrar accesos.", status: 403 };
}
