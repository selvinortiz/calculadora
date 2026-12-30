"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { announceOrganizationChange } from "./organization-switcher";
import styles from "./organization-settings.module.css";

type Fields = { name: string; defaultRecipient: string; financing: string; receipt: string; adjustment: string };

export function OrganizationForm({ recipient }: { recipient: string }) {
  const [fields, setFields] = useState<Fields>({ name: "", defaultRecipient: recipient, financing: "FIN", receipt: "REC", adjustment: "AJU" });
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setNotice("");
    try {
      const response = await fetch("/api/organizations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: fields.name,
          defaultRecipient: fields.defaultRecipient,
          prefixes: { financing: fields.financing.toUpperCase(), receipt: fields.receipt.toUpperCase(), adjustment: fields.adjustment.toUpperCase() },
        }),
      });
      const result = await response.json() as { id?: string; message?: string };
      if (!response.ok || !result.id) {
        setNotice(result.message || "No fue posible crear la organización.");
        setSaving(false);
        return;
      }
      announceOrganizationChange(result.id);
      window.location.replace("/");
    } catch {
      setNotice("No pudimos confirmar la creación. Vuelve a intentarlo; no se duplicará.");
      setSaving(false);
    }
  }

  function field(key: keyof Fields, label: string, maxLength: number, required = true) {
    return <label className={styles.field}><span>{label}</span><input name={key} value={fields[key]} maxLength={maxLength} required={required} onChange={(event) => setFields((current) => ({ ...current, [key]: event.target.value }))} /></label>;
  }

  return <div className={styles.grid}>
    <section className={styles.card}>
      <header><p>Organización</p><h2>Datos generales</h2></header>
      <form className={styles.form} onSubmit={submit}>
        {field("name", "Nombre", 100)}
        {field("defaultRecipient", "Recibido por", 80, false)}
        <div className={styles.prefixGrid}>
          {field("financing", "Financiamientos", 12)}
          {field("receipt", "Recibos", 12)}
          {field("adjustment", "Ajustes", 12)}
        </div>
        {notice && <p className={styles.notice} role="alert">{notice}</p>}
        <div className={styles.actions}><Link href="/configuracion">Cancelar</Link><button type="submit" disabled={saving}>{saving ? "Creando…" : "Crear organización"}</button></div>
      </form>
    </section>
    <aside className={styles.preview}>
      <header><p>En los documentos</p><h2>Cómo se usarán</h2></header>
      <dl>
        <div><dt>Acreedor</dt><dd>{fields.name.trim() || "Nombre de la organización"}</dd></div>
        <div><dt>Primer financiamiento</dt><dd>{fields.financing.toUpperCase() || "FIN"}-000001</dd></div>
      </dl>
    </aside>
  </div>;
}
