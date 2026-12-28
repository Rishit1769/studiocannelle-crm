"use client";

import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import Link from "next/link";
import { useState } from "react";
import { API, Empty, Field, Files, Loading, Modal, PageHeader, Status, buttonClass, formatWhen, fromLocalInput, humanize, inputClass, send, toLocalInput, useAction, useLive, useOptions, type Options } from "./ui";

type Proposal = {
  id: string; clientId: string; number: number; scope: string; amount: string; currency: string; status: string;
  sentAt: string | null; validUntil: string | null; version: number;
  client: { brandName: string }; services: { serviceId: string; service: { name: string } }[];
  files: { id: string; name: string; sizeBytes: number }[];
};
type Template = { id: string; serviceId: string; title: string; scope: string; priceMin: string; priceMax: string; currency: string; version: number; service: { name: string } };

const NEXT: Record<string, string[]> = { DRAFT: ["SENT"], SENT: ["ACCEPTED", "DECLINED", "EXPIRED"] };

export function ProposalsClient({ clientId }: { clientId?: string }) {
  const list = useLive<{ items: Proposal[]; timeZone: string }>(`${API}/proposals${clientId ? `?clientId=${encodeURIComponent(clientId)}` : ""}`);
  const options = useOptions();
  const action = useAction(list.refresh);
  const [editing, setEditing] = useState<{ source: Proposal | null; newVersion: boolean } | null>(null);
  if (!list.data) return <Loading error={list.error} />;
  const { items, timeZone } = list.data;

  return (
    <div className="space-y-4">
      {clientId ? (
        <Button variant="outline" size="sm" type="button" onClick={() => setEditing({ source: null, newVersion: false })}>New proposal</Button>
      ) : (
        <PageHeader title="Proposals" hint="Sent proposals are locked. Revise by creating a new version.">
          <Link className={buttonClass} href="/settings/templates">Service templates</Link>
          <Button size="sm" type="button" onClick={() => setEditing({ source: null, newVersion: false })}>New proposal</Button>
        </PageHeader>
      )}
      <Status error={action.error} message={action.message} />
      {items.length === 0 ? <Empty>No proposals yet.</Empty> : null}
      <ul className="space-y-2">
        {items.map((p) => (
          <li key={p.id} className="space-y-2 rounded-lg border border-border bg-card p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-sm font-semibold">
                <Link href={`/clients/${p.clientId}`} className="hover:underline">{p.client.brandName}</Link> · v{p.number}
              </h2>
              <span className="text-sm tabular-nums">{p.currency} {Number(p.amount).toLocaleString("en-IN")} · {humanize(p.status)}</span>
            </div>
            <p className="line-clamp-3 whitespace-pre-wrap text-sm">{p.scope}</p>
            <p className="text-xs text-muted-foreground">
              {p.services.map((s) => s.service.name).join(", ") || "No service selected"}
              {p.sentAt ? ` · sent ${formatWhen(p.sentAt, timeZone)}` : ""}
              {p.validUntil ? ` · valid until ${formatWhen(p.validUntil, timeZone)}` : ""}
            </p>
            <div className="flex flex-wrap gap-2">
              {(NEXT[p.status] ?? []).map((status) => (
                <Button variant="outline" size="sm" key={status} type="button" disabled={action.busy}
                  onClick={() => {
                    if (!window.confirm(`Mark version ${p.number} as ${status.toLowerCase()}?`)) return;
                    void action.run(() => send(`proposals/${p.id}`, "PATCH", { expectedVersion: p.version, status }), "Updated.");
                  }}>
                  Mark {status.toLowerCase()}
                </Button>
              ))}
              {p.status === "DRAFT" ? <Button variant="outline" size="sm" type="button" onClick={() => setEditing({ source: p, newVersion: false })}>Edit draft</Button> : null}
              <Button variant="outline" size="sm" type="button" onClick={() => setEditing({ source: p, newVersion: true })}>New version</Button>
              <Button variant="unstyled" size="none" type="button" className="text-sm text-destructive underline"
                onClick={() => {
                  if (!window.confirm("Move this proposal to Trash?")) return;
                  void action.run(() => send("trash/delete", "POST", { entityType: "Proposal", id: p.id, expectedVersion: p.version }), "Moved to Trash.");
                }}>
                Trash
              </Button>
            </div>
            <Files parent="proposalId" id={p.id} files={p.files} onChange={list.refresh} />
          </li>
        ))}
      </ul>
      {editing && options ? (
        <Modal title={editing.source && !editing.newVersion ? "Edit draft" : "New proposal version"} onClose={() => setEditing(null)}>
          <ProposalForm {...editing} clientId={clientId} options={options} zone={timeZone} onSaved={() => { setEditing(null); list.refresh(); }} />
        </Modal>
      ) : null}
    </div>
  );
}

function ProposalForm({ source, newVersion, clientId, options, zone, onSaved }: {
  source: Proposal | null; newVersion: boolean; clientId?: string; options: Options; zone: string; onSaved: () => void;
}) {
  const templates = useLive<{ items: Template[] }>(`${API}/templates`, 60_000);
  const action = useAction(onSaved);
  const [scope, setScope] = useState(source?.scope ?? "");
  const [amount, setAmount] = useState(source ? String(Number(source.amount)) : "");
  const [currency, setCurrency] = useState(source?.currency ?? "INR");
  const [services, setServices] = useState<string[]>(source?.services.map((s) => s.serviceId) ?? []);
  const editingDraft = source !== null && !newVersion;
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const body = { scope, amount, currency, serviceIds: services, validUntil: fromLocalInput(String(form.get("validUntil")), zone) };
        void action.run(() =>
          editingDraft
            ? send(`proposals/${source.id}`, "PATCH", { ...body, expectedVersion: source.version })
            : send("proposals", "POST", { ...body, clientId: source?.clientId ?? clientId ?? String(form.get("clientId")) }),
        );
      }}
    >
      {!source && !clientId ? (
        <Field label="Client">
          <NativeSelect name="clientId" required defaultValue="" className={inputClass}>
            <option value="" disabled>Choose a client</option>
            {options.clients.map((c) => <option key={c.id} value={c.id}>{c.brandName}</option>)}
          </NativeSelect>
        </Field>
      ) : null}
      <Field label="Start from a template">
        <NativeSelect className={inputClass} value="" onChange={(e) => {
          const template = templates.data?.items.find((t) => t.id === e.target.value);
          if (!template) return;
          setScope(template.scope);
          setAmount(String(Number(template.priceMin)));
          setCurrency(template.currency);
          setServices([template.serviceId]);
        }}>
          <option value="">None</option>
          {templates.data?.items.map((t) => (
            <option key={t.id} value={t.id}>{t.title} ({t.currency} {Number(t.priceMin)}–{Number(t.priceMax)})</option>
          ))}
        </NativeSelect>
      </Field>
      <fieldset className="flex flex-wrap gap-3 text-sm">
        <legend className="text-xs font-medium text-muted-foreground">Services</legend>
        {options.services.map((s) => (
          <label key={s.id} className="flex items-center gap-1.5">
            <input type="checkbox" checked={services.includes(s.id)}
              onChange={(e) => setServices((list) => (e.target.checked ? [...list, s.id] : list.filter((x) => x !== s.id)))} />
            {s.name}
          </label>
        ))}
      </fieldset>
      <Field label="Scope"><Textarea required rows={6} value={scope} onChange={(e) => setScope(e.target.value)} className={inputClass} /></Field>
      <div className="grid grid-cols-3 gap-3">
        <div className="col-span-2"><Field label="Amount"><Input required inputMode="decimal" pattern="\d+(\.\d{1,4})?" value={amount} onChange={(e) => setAmount(e.target.value)} className={inputClass} /></Field></div>
        <Field label="Currency"><Input required maxLength={3} value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} className={inputClass} /></Field>
      </div>
      <Field label="Valid until"><Input type="datetime-local" name="validUntil" defaultValue={toLocalInput(source?.validUntil, zone)} className={inputClass} /></Field>
      <Button size="sm" disabled={action.busy}>{editingDraft ? "Save draft" : "Create version"}</Button>
      <Status error={action.error} />
    </form>
  );
}

export function TemplatesClient() {
  const templates = useLive<{ items: Template[] }>(`${API}/templates`);
  const options = useOptions();
  const action = useAction(templates.refresh);
  const [editing, setEditing] = useState<Template | "new" | null>(null);
  if (!templates.data) return <Loading error={templates.error} />;
  const current = editing === "new" ? null : editing;
  return (
    <div className="space-y-4">
      <PageHeader title="Service templates" hint="Reusable scope and price ranges for proposals.">
        <Button size="sm" type="button" onClick={() => setEditing("new")}>New template</Button>
      </PageHeader>
      <Status error={action.error} message={action.message} />
      {templates.data.items.length === 0 ? <Empty>No templates yet.</Empty> : null}
      <ul className="space-y-2">
        {templates.data.items.map((t) => (
          <li key={t.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card p-3 text-sm">
            <span className="flex-1">
              <span className="font-medium">{t.title}</span> · {t.service.name} · {t.currency} {Number(t.priceMin)}–{Number(t.priceMax)}
            </span>
            <Button variant="outline" size="sm" type="button" onClick={() => setEditing(t)}>Edit</Button>
            <Button variant="unstyled" size="none" type="button" className="text-destructive underline"
              onClick={() => window.confirm(`Remove "${t.title}"?`) && void action.run(() => send(`templates/${t.id}`, "DELETE"), "Removed.")}>
              Remove
            </Button>
          </li>
        ))}
      </ul>
      {editing && options ? (
        <Modal title={current ? "Edit template" : "New template"} onClose={() => setEditing(null)}>
          <form className="space-y-3" onSubmit={(event) => {
            event.preventDefault();
            const body = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, unknown>;
            if (current) body.expectedVersion = current.version;
            void action
              .run(() => send(current ? `templates/${current.id}` : "templates", current ? "PUT" : "POST", body))
              .then((ok) => ok && setEditing(null));
          }}>
            <Field label="Service">
              <NativeSelect name="serviceId" required defaultValue={current?.serviceId} className={inputClass}>
                {options.services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </NativeSelect>
            </Field>
            <Field label="Title"><Input name="title" required defaultValue={current?.title} className={inputClass} /></Field>
            <Field label="Scope"><Textarea name="scope" required rows={5} defaultValue={current?.scope} className={inputClass} /></Field>
            <div className="grid grid-cols-3 gap-3">
              <Field label="Minimum"><Input name="priceMin" required inputMode="decimal" defaultValue={current ? String(Number(current.priceMin)) : ""} className={inputClass} /></Field>
              <Field label="Maximum"><Input name="priceMax" required inputMode="decimal" defaultValue={current ? String(Number(current.priceMax)) : ""} className={inputClass} /></Field>
              <Field label="Currency"><Input name="currency" required maxLength={3} defaultValue={current?.currency ?? "INR"} className={inputClass} /></Field>
            </div>
            <Button size="sm" disabled={action.busy}>Save template</Button>
            <Status error={action.error} />
          </form>
        </Modal>
      ) : null}
    </div>
  );
}
