"use client";

import { telHref } from "@/lib/utils";
import { retentionDays } from "@/lib/workspace-general";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useState, type FormEvent } from "react";
import type { ClientDetail, ContactResponse } from "@/server/services/clients";
import {
  clientSend,
  describeClientApiError,
  duplicateWarningLabel,
  duplicateWarningsFromError,
  isDuplicateWarningError,
  isStaleVersionError,
  type DuplicateWarningView,
} from "./api";

const INPUT_CLASS =
  "min-h-9 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const LABEL_CLASS = "block text-sm font-medium text-foreground";

type ContactFields = {
  name: string;
  title: string;
  phone: string;
  email: string;
  isPrimary: boolean;
};

function ContactForm({
  contact,
  defaultPrimary,
  submitLabel,
  pending,
  onSubmit,
  onCancel,
}: {
  contact?: ContactResponse;
  defaultPrimary?: boolean;
  submitLabel: string;
  pending: boolean;
  onSubmit: (fields: ContactFields) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(contact?.name ?? "");
  const [title, setTitle] = useState(contact?.title ?? "");
  const [phone, setPhone] = useState(contact?.phone ?? "");
  const [email, setEmail] = useState(contact?.email ?? "");
  const [isPrimary, setIsPrimary] = useState(contact?.isPrimary ?? defaultPrimary ?? false);
  const [error, setError] = useState("");
  const idPrefix = contact ? `contact-edit-${contact.id}` : "contact-new";

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim()) {
      setError("Contact name is required.");
      return;
    }
    setError("");
    onSubmit({
      name: name.trim(),
      title: title.trim(),
      phone: phone.trim(),
      email: email.trim(),
      isPrimary: contact?.isPrimary ? true : isPrimary,
    });
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-3 rounded-md border border-border bg-muted/30 p-3">
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <label htmlFor={`${idPrefix}-name`} className={LABEL_CLASS}>
            Contact name
          </label>
          <Input
            id={`${idPrefix}-name`}
            type="text"
            required
            value={name}
            maxLength={200}
            disabled={pending}
            onChange={(event) => setName(event.target.value)}
            className={INPUT_CLASS}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor={`${idPrefix}-title`} className={LABEL_CLASS}>
            Title (optional)
          </label>
          <Input
            id={`${idPrefix}-title`}
            type="text"
            value={title}
            maxLength={120}
            disabled={pending}
            onChange={(event) => setTitle(event.target.value)}
            className={INPUT_CLASS}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor={`${idPrefix}-phone`} className={LABEL_CLASS}>
            Phone
          </label>
          <Input
            id={`${idPrefix}-phone`}
            type="tel"
            inputMode="tel"
            value={phone}
            maxLength={40}
            disabled={pending}
            onChange={(event) => setPhone(event.target.value)}
            className={INPUT_CLASS}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor={`${idPrefix}-email`} className={LABEL_CLASS}>
            Email
          </label>
          <Input
            id={`${idPrefix}-email`}
            type="email"
            inputMode="email"
            value={email}
            maxLength={320}
            disabled={pending}
            onChange={(event) => setEmail(event.target.value)}
            className={INPUT_CLASS}
          />
        </div>
      </div>
      <div className="space-y-1">
        <label htmlFor={`${idPrefix}-primary`} className="inline-flex items-start gap-2 text-sm text-foreground">
          <input
            id={`${idPrefix}-primary`}
            type="checkbox"
            checked={isPrimary}
            disabled={pending || Boolean(contact?.isPrimary)}
            onChange={(event) => setIsPrimary(event.target.checked)}
            className="mt-0.5 h-4 w-4 rounded border-border"
          />
          {contact?.isPrimary
            ? "Primary contact (set another contact as primary to change)"
            : "Set as primary contact"}
        </label>
        {!contact && !isPrimary ? (
          <p className="text-xs text-muted-foreground">
            The first active contact becomes primary automatically.
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="none"
          type="submit"
          disabled={pending}
          className="min-h-9 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
        >
          {pending ? "Saving…" : submitLabel}
        </Button>
        <Button variant="outline" size="none"
          type="button"
          disabled={pending}
          onClick={onCancel}
          className="min-h-9 rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

type PendingDuplicate = {
  kind: "add" | "edit";
  contactId: string | null;
  body: Record<string, unknown>;
};

export function ClientContacts({
  client,
  onRefresh,
  onReload,
}: {
  client: ClientDetail;
  onRefresh: () => Promise<void>;
  onReload: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState("");
  const [actionNotice, setActionNotice] = useState("");
  const [stale, setStale] = useState(false);
  const [duplicateWarnings, setDuplicateWarnings] = useState<DuplicateWarningView[]>([]);
  const [duplicateConfirmed, setDuplicateConfirmed] = useState(false);
  const [pendingDuplicate, setPendingDuplicate] = useState<PendingDuplicate | null>(null);

  async function runMutation(
    kind: "add" | "edit" | "delete",
    contactId: string | null,
    body: Record<string, unknown>,
    confirmDuplicate: boolean,
  ) {
    setPending(true);
    setActionError("");
    setActionNotice("");
    setStale(false);
    try {
      const base = `/api/clients/${encodeURIComponent(client.id)}/contacts`;
      if (kind === "add") {
        await clientSend(`${base}`, "POST", {
          ...body,
          ...(confirmDuplicate ? { confirmDuplicate: true } : {}),
        });
      } else if (kind === "edit" && contactId) {
        await clientSend(`${base}/${encodeURIComponent(contactId)}`, "PATCH", {
          ...body,
          ...(confirmDuplicate ? { confirmDuplicate: true } : {}),
        });
      } else if (kind === "delete" && contactId) {
        await clientSend(`${base}/${encodeURIComponent(contactId)}`, "DELETE", body);
      }
      setAdding(false);
      setEditingId(null);
      setDeletingId(null);
      setPendingDuplicate(null);
      setDuplicateWarnings([]);
      setDuplicateConfirmed(false);
      setActionNotice(
        kind === "add"
          ? "Contact added."
          : kind === "edit"
            ? "Contact updated."
            : `Contact moved to Trash. It can be restored for ${retentionDays()} days.`,
      );
      await onRefresh();
    } catch (error) {
      if (isDuplicateWarningError(error)) {
        setDuplicateWarnings(duplicateWarningsFromError(error));
        setDuplicateConfirmed(false);
        if (kind !== "delete") {
          setPendingDuplicate({ kind, contactId, body });
        }
        setActionError(
          "Possible duplicate match found. Review the matches and confirm to save anyway.",
        );
      } else if (isStaleVersionError(error)) {
        setStale(true);
        setActionError("This contact changed by someone else. Reload the latest data and try again.");
      } else {
        setActionError(describeClientApiError(error));
      }
    } finally {
      setPending(false);
    }
  }

  function handleRetryDuplicate() {
    if (!pendingDuplicate) return;
    void runMutation(
      pendingDuplicate.kind,
      pendingDuplicate.contactId,
      pendingDuplicate.body,
      true,
    );
  }

  function reloadContacts() {
    setAdding(false);
    setEditingId(null);
    setDeletingId(null);
    setActionError("");
    setStale(false);
    setPendingDuplicate(null);
    setDuplicateWarnings([]);
    onReload();
  }

  return (
    <section
      aria-labelledby="contacts-heading"
      className="space-y-3 rounded-lg border border-border bg-card p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="contacts-heading" className="text-lg font-semibold tracking-tight text-foreground">
            Contacts
          </h2>
          <p className="text-sm text-muted-foreground">
            Multiple contacts are supported. Exactly one active contact stays primary.
          </p>
        </div>
        {!adding ? (
          <Button variant="outline" size="none"
            type="button"
            onClick={() => {
              setAdding(true);
              setEditingId(null);
              setDeletingId(null);
              setActionError("");
              setPendingDuplicate(null);
              setDuplicateWarnings([]);
            }}
            className="min-h-9 rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Add contact
          </Button>
        ) : null}
      </div>

      {actionError ? (
        <div
          role="alert"
          className="space-y-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
        >
          <p>{actionError}</p>
          {duplicateWarnings.length > 0 ? (
            <div className="space-y-2 text-foreground">
              <ul className="list-disc space-y-1 pl-5 text-sm">
                {duplicateWarnings.map((warning, index) => (
                  <li key={`${warning.type}-${warning.normalizedValue}-${index}`}>
                    {duplicateWarningLabel(warning)}
                  </li>
                ))}
              </ul>
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={duplicateConfirmed}
                  onChange={(event) => setDuplicateConfirmed(event.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-border"
                />
                I understand this contact may duplicate an existing contact and want to save anyway.
              </label>
              <Button variant="unstyled" size="none"
                type="button"
                disabled={pending || !duplicateConfirmed || !pendingDuplicate}
                onClick={handleRetryDuplicate}
                className="min-h-9 rounded-md bg-destructive px-3 py-1.5 text-sm font-medium text-white disabled:opacity-60"
              >
                Confirm duplicate override and save contact
              </Button>
            </div>
          ) : null}
          {stale ? (
            <Button variant="outline" size="none"
              type="button"
              onClick={reloadContacts}
              className="min-h-9 rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted"
            >
              Reload latest
            </Button>
          ) : null}
        </div>
      ) : null}

      {actionNotice ? (
        <p role="status" className="text-sm text-muted-foreground">
          {actionNotice}
        </p>
      ) : null}

      {adding ? (
        <ContactForm
          key="contact-new"
          defaultPrimary={client.contacts.length === 0}
          submitLabel="Add contact"
          pending={pending}
          onSubmit={(fields) => {
            const body: Record<string, unknown> = { name: fields.name };
            if (fields.title) body.title = fields.title;
            if (fields.phone) body.phone = fields.phone;
            if (fields.email) body.email = fields.email;
            if (fields.isPrimary) body.isPrimary = true;
            void runMutation("add", null, body, false);
          }}
          onCancel={() => setAdding(false)}
        />
      ) : null}

      {client.contacts.length === 0 ? (
        <p className="rounded-md border border-dashed border-border p-4 text-sm text-muted-foreground">
          No contacts yet.
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {client.contacts.map((contact) => {
            const editing = editingId === contact.id;
            const deleting = deletingId === contact.id;
            return (
              <li key={contact.id} className="space-y-2 py-3 first:pt-0 last:pb-0">
                {editing ? (
                  <ContactForm
                    key={`contact-edit-${contact.id}-${contact.version}`}
                    contact={contact}
                    submitLabel="Save contact"
                    pending={pending}
                    onSubmit={(fields) => {
                      const body: Record<string, unknown> = {
                        expectedVersion: contact.version,
                        name: fields.name,
                        title: fields.title || null,
                        phone: fields.phone || null,
                        email: fields.email || null,
                      };
                      if (fields.isPrimary && !contact.isPrimary) body.isPrimary = true;
                      void runMutation("edit", contact.id, body, false);
                    }}
                    onCancel={() => setEditingId(null)}
                  />
                ) : (
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-0.5 text-sm">
                      <p className="flex flex-wrap items-center gap-2 font-medium text-foreground">
                        <span className="break-words">{contact.name}</span>
                        {contact.isPrimary ? (
                          <span className="rounded-full border border-accent/40 bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-foreground">
                            Primary
                          </span>
                        ) : null}
                      </p>
                      {contact.title ? (
                        <p className="text-xs text-muted-foreground">{contact.title}</p>
                      ) : null}
                      {contact.phone ? (
                        <p className="text-xs text-foreground">
                          {!client.doNotContact && telHref(contact.phone) ? (
                            <a className="inline-block py-1 underline" href={telHref(contact.phone)!}>
                              {contact.phone}
                            </a>
                          ) : (
                            contact.phone
                          )}
                        </p>
                      ) : null}
                      {contact.email ? (
                        <p className="text-xs break-all text-muted-foreground">{contact.email}</p>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button variant="outline" size="none"
                        type="button"
                        onClick={() => {
                          setEditingId(contact.id);
                          setAdding(false);
                          setDeletingId(null);
                          setActionError("");
                          setPendingDuplicate(null);
                          setDuplicateWarnings([]);
                        }}
                        className="min-h-9 rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        Edit contact
                      </Button>
                      <Button variant="outline" size="none"
                        type="button"
                        onClick={() => {
                          setDeletingId(deleting ? null : contact.id);
                          setActionError("");
                          setPendingDuplicate(null);
                          setDuplicateWarnings([]);
                        }}
                        className="min-h-9 rounded-md border border-destructive/50 px-3 py-1.5 text-xs font-medium text-destructive hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        Delete contact
                      </Button>
                    </div>
                  </div>
                )}

                {deleting ? (
                  <div className="space-y-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm">
                    <p>
                      Delete {contact.name}? The contact moves to Trash for {retentionDays()} days.
                      {contact.isPrimary
                        ? " The next active contact becomes primary automatically if one exists."
                        : ""}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button variant="unstyled" size="none"
                        type="button"
                        disabled={pending}
                        onClick={() =>
                          void runMutation(
                            "delete",
                            contact.id,
                            { expectedVersion: contact.version },
                            false,
                          )
                        }
                        className="min-h-9 rounded-md bg-destructive px-3 py-1.5 text-xs font-medium text-white disabled:opacity-60"
                      >
                        {pending ? "Deleting…" : "Confirm delete contact"}
                      </Button>
                      <Button variant="outline" size="none"
                        type="button"
                        disabled={pending}
                        onClick={() => setDeletingId(null)}
                        className="min-h-9 rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-60"
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
