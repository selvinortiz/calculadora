"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { BuildingOffice2Icon, CheckIcon, ChevronUpDownIcon, PlusIcon } from "@heroicons/react/24/outline";
import styles from "./organization-switcher.module.css";

export type SwitcherOrganization = { id: string; name: string };

const CHANNEL = "calculacuota:organization";

/** Tells other open tabs that they are showing the previous organization. */
export function announceOrganizationChange(organizationId: string) {
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage(organizationId);
  channel.close();
}

export function OrganizationSwitcher({ activeId, canCreate, collapsed, organizations }: {
  activeId: string;
  canCreate: boolean;
  collapsed: boolean;
  organizations: SwitcherOrganization[];
}) {
  const [open, setOpen] = useState(false);
  const [switchingId, setSwitchingId] = useState("");
  const [error, setError] = useState("");
  const [changedElsewhere, setChangedElsewhere] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const active = organizations.find((organization) => organization.id === activeId);
  const activeName = active?.name || "Organización";
  const hasMenu = organizations.length > 1 || canCreate;

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = (event) => setChangedElsewhere(event.data !== activeId);
    return () => channel.close();
  }, [activeId]);

  useEffect(() => {
    if (!open) return;
    function closeOutside(event: PointerEvent) {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    }
    function closeWithEscape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      triggerRef.current?.focus();
    }
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeWithEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeWithEscape);
    };
  }, [open]);

  async function switchTo(organizationId: string) {
    if (switchingId) return;
    if (organizationId === activeId) { setOpen(false); return; }
    setSwitchingId(organizationId);
    setError("");
    try {
      const response = await fetch("/api/organizations/active", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId }),
      });
      if (!response.ok) {
        const result = await response.json() as { message?: string };
        setError(result.message || "No fue posible cambiar de organización.");
        setSwitchingId("");
        return;
      }
      announceOrganizationChange(organizationId);
      // A full load discards every page and form that belongs to the previous organization.
      window.location.replace("/");
    } catch {
      setError("No fue posible cambiar de organización. Revisa tu conexión.");
      setSwitchingId("");
    }
  }

  const summary = <>
    <span className={styles.icon} aria-hidden="true"><BuildingOffice2Icon /></span>
    <span className={styles.copy}><small>Organización</small><strong>{activeName}</strong></span>
  </>;

  return <div className={styles.switcher} data-collapsed={collapsed} ref={rootRef}>
    {hasMenu
      ? <button className={styles.trigger} type="button" ref={triggerRef} aria-expanded={open} aria-controls={panelId} aria-label={`Organización: ${activeName}. Cambiar`} title={collapsed ? activeName : undefined} onClick={() => setOpen((current) => !current)}>
          {summary}<ChevronUpDownIcon className={styles.chevron} aria-hidden="true" />
        </button>
      : <div className={styles.trigger} title={collapsed ? activeName : undefined}>{summary}</div>}
    {open && <div className={styles.panel} id={panelId}>
      <ul aria-label="Tus organizaciones">
        {organizations.map((organization) => <li key={organization.id}>
          <button type="button" aria-current={organization.id === activeId ? "true" : undefined} disabled={Boolean(switchingId)} onClick={() => void switchTo(organization.id)}>
            <span>{switchingId === organization.id ? "Cambiando…" : organization.name}</span>
            {organization.id === activeId && <CheckIcon aria-hidden="true" />}
          </button>
        </li>)}
      </ul>
      {error && <p role="alert">{error}</p>}
      {canCreate && <Link href="/configuracion/organizaciones/nueva" onClick={() => setOpen(false)}><PlusIcon aria-hidden="true" />Nueva organización</Link>}
    </div>}
    {changedElsewhere && <div className={styles.stale} role="alert">
      <p>Cambiaste de organización en otra pestaña. Esta página muestra datos de <strong>{activeName}</strong> y no podrá guardar cambios.</p>
      <button type="button" onClick={() => window.location.replace("/")}>Recargar</button>
    </div>}
  </div>;
}
