"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import Link from "next/link";
import { API, Empty, Field, Loading, Status, buttonClass, formatWhen, inputClass, send, useAction, useLive } from "./ui";

type Outreach = {
  doNotContact: boolean;
  contacts: { id: string; name: string; whatsapp: string | null; emails: { templateId: string; name: string; href: string }[] }[];
  links: { id: string; label: string; url: string }[];
  emails: { id: string; subject: string; fromAddr: string; sentAt: string }[];
};

export function ConnectTab({ clientId }: { clientId: string }) {
  const feed = useLive<Outreach>(`${API}/outreach/${encodeURIComponent(clientId)}`, 30_000);
  const action = useAction(feed.refresh);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const data = feed.data;
  if (!data) return <Loading error={feed.error} />;

  return (
    <div className="space-y-5">
      <section aria-label="Message a contact" className="space-y-2">
        <h2 className="text-sm font-semibold">Message a contact</h2>
        {data.doNotContact ? (
          <p role="alert" className="text-sm text-destructive">Outreach is blocked: this client is marked do not contact.</p>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              Links open your own mail or WhatsApp app. Nothing is sent from the CRM.{" "}
              <Link href="/settings/email-templates" className="underline">Edit email templates</Link>
            </p>
            {data.contacts.length === 0 ? <Empty>Add a contact to message them.</Empty> : null}
            <ul className="space-y-2">
              {data.contacts.map((contact) => (
                <li key={contact.id} className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-medium">{contact.name}</span>
                  {contact.whatsapp ? (
                    <a className={buttonClass} href={contact.whatsapp} target="_blank" rel="noopener noreferrer">WhatsApp</a>
                  ) : null}
                  {contact.emails.map((email) => (
                    <a key={email.templateId} className={buttonClass} href={email.href}>Email: {email.name}</a>
                  ))}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section aria-label="Storage links" className="space-y-2">
        <h2 className="text-sm font-semibold">Storage and reference links</h2>
        <ul className="space-y-1">
          {data.links.map((link) => (
            <li key={link.id} className="flex items-center gap-2 text-sm">
              <a className="underline" href={link.url} target="_blank" rel="noopener noreferrer">{link.label}</a>
              <Button variant="unstyled" size="none" type="button" className="text-xs text-muted-foreground underline" aria-label={`Remove link ${link.label}`}
                onClick={() => void action.run(() => send(`links/${link.id}`, "DELETE"), "Removed.")}>
                Remove
              </Button>
            </li>
          ))}
        </ul>
        <form
          className="grid gap-2 sm:grid-cols-[1fr_2fr_auto] sm:items-end"
          onSubmit={(event) => {
            event.preventDefault();
            const element = event.currentTarget;
            const form = new FormData(element);
            void action
              .run(() => send(`outreach/${clientId}/links`, "POST", { label: form.get("label"), url: form.get("url") }), "Link added.")
              .then((ok) => ok && element.reset());
          }}
        >
          <Field label="Link label"><Input name="label" required maxLength={120} className={inputClass} /></Field>
          <Field label="Link address"><Input name="url" type="url" required maxLength={500} className={inputClass} /></Field>
          <Button variant="outline" size="sm" disabled={action.busy}>Add link</Button>
        </form>
      </section>

      <section aria-label="Logged email" className="space-y-2">
        <h2 className="text-sm font-semibold">Logged email</h2>
        <Button variant="outline" size="sm" type="button" disabled={action.busy}
          onClick={() => void action.run(() => send(`outreach/${clientId}/gmail`, "POST", {}), "Gmail checked.")}>
          Check my Gmail
        </Button>
        <p className="text-xs text-muted-foreground">
          Stores date, subject and sender of messages with these contacts.{" "}
          <Link href="/settings/integrations" className="underline">Connection settings</Link>
        </p>
        <ul className="space-y-1">
          {data.emails.map((email) => (
            <li key={email.id} className="text-sm">
              {email.subject}
              <span className="block text-xs text-muted-foreground">{email.fromAddr} · {formatWhen(email.sentAt, zone)}</span>
            </li>
          ))}
        </ul>
      </section>
      <Status error={action.error} message={action.message} />
    </div>
  );
}
