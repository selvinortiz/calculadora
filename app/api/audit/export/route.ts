import { NextResponse } from "next/server";
import { getCurrentPortalSession } from "@/lib/current-portal-session";
import { PASSWORD_CHANGE_REQUIRED_MESSAGE } from "@/lib/mutation-response";
import { fetchAllRows } from "@/lib/supabase/fetch-all-rows";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const MAX_EXPORTED_EVENTS = 10_000;

export async function GET() {
  const session = await getCurrentPortalSession();
  if (!session) return NextResponse.json({ message: "Inicia sesión nuevamente." }, { status: 401 });
  if (session.mustChangePassword) return NextResponse.json({ message: PASSWORD_CHANGE_REQUIRED_MESSAGE }, { status: 403 });
  if (session.role !== "owner") return NextResponse.json({ message: "Solo el propietario puede exportar la auditoría." }, { status: 403 });
  const supabase = await createSupabaseServerClient();
  if (!supabase) return NextResponse.json({ message: "El servicio no está disponible." }, { status: 503 });
  // The cutoff keeps events recorded during the export from shifting its pages.
  const cutoff = new Date().toISOString();
  const { data, error } = await fetchAllRows((from, to) => supabase
    .from("audit_events")
    .select("id,action,entity_type,entity_id,details,created_at,profiles!audit_events_actor_id_fkey(display_name)", { count: "exact" })
    .eq("organization_id", session.organizationId)
    .lte("created_at", cutoff)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(from, to), MAX_EXPORTED_EVENTS);
  if (error) return NextResponse.json({ message: "No fue posible exportar la auditoría." }, { status: 503 });
  const rows = [
    ["id", "fecha", "accion", "responsable", "tipo_entidad", "entidad", "detalle"],
    ...(data || []).map((event) => {
      const profileValue = event.profiles as unknown;
      const profile = (Array.isArray(profileValue) ? profileValue[0] : profileValue) as { display_name?: string } | null;
      return [String(event.id), event.created_at, event.action, profile?.display_name || "Usuario", event.entity_type, event.entity_id, JSON.stringify(event.details)];
    }),
  ];
  const csv = `\uFEFF${rows.map((row) => row.map(csvCell).join(",")).join("\n")}`;
  return new NextResponse(csv, {
    headers: {
      "Cache-Control": "no-store",
      "Content-Disposition": `attachment; filename="auditoria-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Content-Type": "text/csv; charset=utf-8",
    },
  });
}

function csvCell(value: string) {
  const spreadsheetSafe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${spreadsheetSafe.replaceAll('"', '""')}"`;
}
