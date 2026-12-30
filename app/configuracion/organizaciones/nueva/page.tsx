import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { OrganizationForm } from "@/components/organization-form";
import { getCurrentPortalSession } from "@/lib/current-portal-session";

export const metadata: Metadata = { title: "Nueva organización" };

export default async function NewOrganizationPage() {
  const session = await getCurrentPortalSession();
  if (!session) redirect("/acceso");
  if (session.role !== "owner") redirect("/");
  return <main className="appPage">
    <header className="pageHeader"><p className="pageEyebrow">Administración</p><h1 className="pageTitle">Nueva organización</h1><p className="pageIntro">Crea un prestamista con sus propios clientes, financiamientos y numeración.</p></header>
    <OrganizationForm recipient={session.name} />
  </main>;
}
