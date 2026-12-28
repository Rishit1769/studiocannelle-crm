"use client";

import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { API, Field, Loading, PageHeader, Status, inputClass, send, useAction, useLive } from "./ui";

type Template = { id: string; name: string; subject: string; body: string; version: number };

export function EmailTemplatesClient() {
  const feed = useLive<{ items: Template[] }>(`${API}/email-templates`, 30_000);
  if (!feed.data) return <Loading error={feed.error} />;
  return (
    <div className="space-y-4">
      <PageHeader title="Email templates" hint="Use {{brand}}, {{contact}} and {{sender}}. Templates open as drafts in your mail app." />
      {feed.data.items.map((template) => (
        <TemplateForm key={`${template.id}:${template.version}`} template={template} onDone={feed.refresh} />
      ))}
      <TemplateForm onDone={feed.refresh} />
    </div>
  );
}

function TemplateForm({ template, onDone }: { template?: Template; onDone: () => void }) {
  const action = useAction(onDone);
  return (
    <form
      aria-label={template ? template.name : "New email template"}
      className="space-y-2 rounded-lg border border-border bg-card p-3"
      onSubmit={(event) => {
        event.preventDefault();
        const element = event.currentTarget;
        const form = new FormData(element);
        const body = { name: form.get("name"), subject: form.get("subject"), body: form.get("body") };
        void action
          .run(() =>
            template
              ? send(`email-templates/${template.id}`, "PUT", { ...body, expectedVersion: template.version })
              : send("email-templates", "POST", body),
          )
          .then((ok) => ok && !template && element.reset());
      }}
    >
      <h2 className="text-sm font-semibold">{template ? template.name : "New template"}</h2>
      <Field label="Name"><Input name="name" required maxLength={120} defaultValue={template?.name} className={inputClass} /></Field>
      <Field label="Subject"><Input name="subject" required maxLength={200} defaultValue={template?.subject} className={inputClass} /></Field>
      <Field label="Body"><Textarea name="body" required rows={4} maxLength={10000} defaultValue={template?.body} className={inputClass} /></Field>
      <div className="flex items-center gap-3">
        <Button size="sm" disabled={action.busy}>{template ? "Save" : "Add template"}</Button>
        {template ? (
          <Button variant="unstyled" size="none" type="button" className="text-sm text-destructive underline" onClick={() => {
            if (window.confirm("Delete this template?")) void action.run(() => send(`email-templates/${template.id}`, "DELETE"), "Deleted.");
          }}>
            Delete
          </Button>
        ) : null}
        <Status error={action.error} message={action.message} />
      </div>
    </form>
  );
}
