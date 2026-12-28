"use client";

import Link from "next/link";
import { type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { INVOICE_STATUSES } from "@/lib/validation/extras";
import { API, Empty, Field, Loading, PageHeader, Status, humanize, send, useAction, useLive, useOptions } from "./ui";

type Invoice = {
  id: string; number: string; amount: string; currency: string; status: string; version: number; overdue: boolean;
  dueOn: string | null; paidOn: string | null; externalUrl: string | null;
  client: { id: string; brandName: string }; project: { id: string; name: string } | null;
};

export function InvoicesClient() {
  const { data, error, refresh } = useLive<{ items: Invoice[]; outstanding: { currency: string; amount: string }[] }>(`${API}/invoices`);
  const options = useOptions();
  const action = useAction(refresh);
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
        externalUrl: form.get("externalUrl") || null,
      }), "Invoice recorded.")
      .then((ok) => ok && element.reset());
  };
  return (
    <div className="space-y-5">
      <PageHeader title="Invoices" hint="Payment tracking. Raise and file the invoice itself in your accounting tool and link it here." />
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
              <NativeSelect aria-label={`Status of ${invoice.number}`} className="!w-auto" value={invoice.status} disabled={action.busy}
                onChange={(e) => void action.run(() => send(`invoices/${invoice.id}`, "PATCH", { expectedVersion: invoice.version, status: e.target.value }))}>
                {INVOICE_STATUSES.map((s) => <option key={s} value={s}>{humanize(s)}</option>)}
              </NativeSelect>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
