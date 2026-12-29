"use client";

import Link from "next/link";
import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { INVOICE_STATUSES } from "@/lib/validation/extras";
import { studioName } from "@/lib/workspace-general";
import { API, Empty, Field, Loading, Modal, PageHeader, Status, buttonClass, humanize, send, useAction, useLive, useOptions } from "./ui";

type Invoice = {
  id: string; number: string; amount: string; currency: string; status: string; version: number; overdue: boolean;
  dueOn: string | null; issuedOn?: string | null; paidOn: string | null; note?: string; externalUrl: string | null;
  client: { id: string; brandName: string }; project: { id: string; name: string } | null;
};
type InvoiceDetail = Invoice & {
  issuedOn: string | null;
  note: string;
  recipient: { name: string; email: string | null; phone: string | null } | null;
};

export function InvoicesClient() {
  const { data, error, refresh } = useLive<{ items: Invoice[]; outstanding: { currency: string; amount: string }[] }>(`${API}/invoices`);
  const options = useOptions();
  const action = useAction(refresh);
  const [openId, setOpenId] = useState("");
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const element = event.currentTarget;
    const form = new FormData(element);
    void action
      .run(() => send("invoices", "POST", {
        clientId: form.get("clientId"),
        number: form.get("number"),
        amount: form.get("amount"),
        currency: form.get("currency"),
        dueOn: form.get("dueOn") || null,
        note: form.get("note") || "",
        externalUrl: form.get("externalUrl") || null,
      }), "Invoice recorded.")
      .then((ok) => ok && element.reset());
  };
  return (
    <div className="space-y-5">
      <PageHeader title="Invoices" hint="Raise invoices in the CRM, preview them, download a PDF or email them to the client." />
      {data?.outstanding.length ? (
        <p className="text-sm font-medium">
          Awaiting payment: {data.outstanding.map((o) => `${o.currency} ${Number(o.amount).toLocaleString("en-IN")}`).join(" · ")}
        </p>
      ) : null}
      <form onSubmit={submit} className="flex flex-wrap items-end gap-2 rounded-lg border border-border bg-card p-3">
        <Field label="Client">
          <NativeSelect name="clientId" required defaultValue="">
            <option value="" disabled>Choose…</option>
            {options?.clients.map((c) => <option key={c.id} value={c.id}>{c.brandName}</option>)}
          </NativeSelect>
        </Field>
        <Field label="Number"><Input name="number" required maxLength={40} /></Field>
        <Field label="Amount"><Input name="amount" required inputMode="decimal" pattern="\d{1,15}(\.\d{1,4})?" /></Field>
        <Field label="Currency"><Input name="currency" required defaultValue="INR" maxLength={3} /></Field>
        <Field label="Due"><Input type="date" name="dueOn" /></Field>
        <Field label="Note"><Input name="note" maxLength={1000} /></Field>
        <Field label="Link in accounting tool"><Input type="url" name="externalUrl" maxLength={500} /></Field>
        <Button size="sm" disabled={action.busy}>Record invoice</Button>
      </form>
      <Status error={action.error ?? error} message={action.message} />
      {!data ? <Loading error={error} /> : data.items.length === 0 ? <Empty>No invoices recorded yet.</Empty> : (
        <ul className="space-y-2">
          {data.items.map((invoice) => (
            <li key={invoice.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card p-3 text-sm">
              <span className="flex-1">
                <span className="font-medium">{invoice.number}</span> · <Link className="underline" href={`/clients/${invoice.client.id}`}>{invoice.client.brandName}</Link>
                <span className="block text-xs text-muted-foreground">
                  {invoice.currency} {Number(invoice.amount).toLocaleString("en-IN")}
                  {invoice.dueOn ? ` · due ${invoice.dueOn.slice(0, 10)}` : ""}
                  {invoice.paidOn ? ` · paid ${invoice.paidOn.slice(0, 10)}` : ""}
                  {invoice.overdue ? <span className="text-destructive"> · Overdue</span> : null}
                </span>
              </span>
              {invoice.externalUrl ? <a className="underline" href={invoice.externalUrl} target="_blank" rel="noreferrer">Open in accounting</a> : null}
              <Button variant="outline" size="sm" type="button" onClick={() => setOpenId(invoice.id)}>Preview / edit</Button>
              <NativeSelect aria-label={`Status of ${invoice.number}`} className="!w-auto" value={invoice.status} disabled={action.busy}
                onChange={(e) => void action.run(() => send(`invoices/${invoice.id}`, "PATCH", { expectedVersion: invoice.version, status: e.target.value }))}>
                {INVOICE_STATUSES.map((s) => <option key={s} value={s}>{humanize(s)}</option>)}
              </NativeSelect>
            </li>
          ))}
        </ul>
      )}
      {openId ? <InvoiceModal id={openId} onClose={() => setOpenId("")} onChanged={refresh} /> : null}
    </div>
  );
}

function InvoiceModal({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const detail = useLive<InvoiceDetail>(`${API}/invoices/${id}`, 30_000);
  const action = useAction(() => { detail.refresh(); onChanged(); });
  const invoice = detail.data;
  if (!invoice) {
    return <Modal title="Invoice" onClose={onClose}><Loading error={detail.error} /></Modal>;
  }
  const recipientEmail = invoice.recipient?.email ?? "";
  const formatDate = (value: string | null) => (value ? value.slice(0, 10) : "—");
  return (
    <Modal title={`Invoice ${invoice.number}`} onClose={onClose}>
      <div className="space-y-4">
        <div className="rounded-lg border border-border bg-muted/30 p-3 text-sm">
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Recipient</p>
          <p className="font-medium">{invoice.recipient?.name ?? invoice.client.brandName}</p>
          <p className="text-muted-foreground">{recipientEmail || "No recipient email on the primary contact"}</p>
        </div>

        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const value = (name: string) => String(form.get(name) ?? "").trim();
            void action.run(() => send(`invoices/${invoice.id}`, "PATCH", {
              expectedVersion: invoice.version,
              number: value("number"),
              amount: value("amount"),
              currency: value("currency"),
              status: value("status"),
              issuedOn: value("issuedOn") || null,
              dueOn: value("dueOn") || null,
              paidOn: value("paidOn") || null,
              note: value("note"),
            }), "Invoice updated.");
          }}
        >
          <Field label="Number"><Input name="number" required defaultValue={invoice.number} maxLength={40} /></Field>
          <Field label="Amount"><Input name="amount" required defaultValue={invoice.amount} inputMode="decimal" pattern="\d{1,15}(\.\d{1,4})?" /></Field>
          <Field label="Currency"><Input name="currency" required defaultValue={invoice.currency} maxLength={3} /></Field>
          <Field label="Status">
            <NativeSelect name="status" defaultValue={invoice.status}>
              {INVOICE_STATUSES.map((s) => <option key={s} value={s}>{humanize(s)}</option>)}
            </NativeSelect>
          </Field>
          <Field label="Issued"><Input type="date" name="issuedOn" defaultValue={formatDate(invoice.issuedOn)} /></Field>
          <Field label="Due"><Input type="date" name="dueOn" defaultValue={formatDate(invoice.dueOn)} /></Field>
          <Field label="Paid"><Input type="date" name="paidOn" defaultValue={formatDate(invoice.paidOn)} /></Field>
          <Field label="Note"><Input name="note" defaultValue={invoice.note} maxLength={1000} /></Field>
          <div className="sm:col-span-2 flex flex-wrap gap-2">
            <Button size="sm" type="submit" disabled={action.busy}>Save changes</Button>
            <a className={buttonClass} href={`/api/work/invoices/${invoice.id}/pdf`}>Download PDF</a>
          </div>
        </form>

        <section aria-label="Invoice preview" className="rounded-xl border border-border bg-card p-5">
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{studioName()}</p>
          <h3 className="mt-1 text-xl font-semibold">Invoice {invoice.number}</h3>
          <p className="text-sm text-muted-foreground">Bill to {invoice.client.brandName}</p>
          {invoice.recipient ? (
            <p className="text-sm text-muted-foreground">
              {invoice.recipient.name}{invoice.recipient.email ? ` · ${invoice.recipient.email}` : ""}
            </p>
          ) : null}
          <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
            <div><dt className="text-xs text-muted-foreground">Issued</dt><dd>{formatDate(invoice.issuedOn)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Due</dt><dd>{formatDate(invoice.dueOn)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Status</dt><dd>{humanize(invoice.status)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Project</dt><dd>{invoice.project?.name ?? "—"}</dd></div>
          </dl>
          <p className="mt-4 text-2xl font-semibold">{invoice.currency} {Number(invoice.amount).toLocaleString("en-IN")}</p>
          {invoice.note ? <p className="mt-2 whitespace-pre-wrap text-sm text-muted-foreground">{invoice.note}</p> : null}
        </section>

        <form
          className="space-y-3 rounded-lg border border-border p-3"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const to = String(form.get("to") ?? "").trim();
            void action.run(() => send(`invoices/${invoice.id}/email`, "POST", {
              to,
              subject: String(form.get("subject") ?? "").trim(),
              message: String(form.get("message") ?? "").trim(),
              confirm: true,
            }), "Invoice email sent.");
          }}
        >
          <Field label="Recipient email"><Input name="to" type="email" required defaultValue={recipientEmail} /></Field>
          <Field label="Subject"><Input name="subject" required defaultValue={`Invoice ${invoice.number} from ${studioName()}`} maxLength={200} /></Field>
          <Field label="Message"><Textarea name="message" required rows={3} defaultValue={`Hello,\n\nPlease find invoice ${invoice.number} for ${invoice.currency} ${Number(invoice.amount).toLocaleString("en-IN")}.`} /></Field>
          <Button size="sm" type="submit" disabled={action.busy}>Send invoice email (after preview)</Button>
          <p className="text-xs text-muted-foreground">The recipient and preview above are shown before sending; clicking this button sends the email once.</p>
        </form>
        <Status error={action.error} message={action.message} />
      </div>
    </Modal>
  );
}
