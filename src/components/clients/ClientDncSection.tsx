"use client";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useState, type FormEvent } from "react";
import type { ClientDetail } from "@/server/services/clients";
import {
  clientSend,
  describeClientApiError,
  isStaleVersionError,
} from "./api";

export function ClientDncSection({
  client,
  onSaved,
  onReload,
}: {
  client: ClientDetail;
  onSaved: (client: ClientDetail) => void;
  onReload: () => void;
}) {
  const [doNotContact, setDoNotContact] = useState(client.doNotContact);
  const [reason, setReason] = useState(client.doNotContactReason ?? "");
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);

  const flagChanged = doNotContact !== client.doNotContact;
  const reasonChanged = reason.trim() !== (client.doNotContactReason ?? "").trim();
  const changed = flagChanged || reasonChanged;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setStale(false);
    if (!changed) {
      setError("No do-not-contact changes to save.");
      return;
    }
    if (!reason.trim()) {
      setError("A reason is required for any do-not-contact change.");
      return;
    }
    if (!confirmed) {
      setError("Confirm this do-not-contact change before saving.");
      return;
    }
    setPending(true);
    try {
      const response = await clientSend<{ client: ClientDetail }>(
        `/api/clients/${encodeURIComponent(client.id)}`,
        "PATCH",
        {
          expectedVersion: client.version,
          doNotContact,
          doNotContactReason: reason.trim(),
          doNotContactConfirmed: true,
        },
      );
      onSaved(response.client);
    } catch (err) {
      if (isStaleVersionError(err)) {
        setStale(true);
        setError("This client changed by someone else. Reload the latest data and try again.");
      } else {
        setError(describeClientApiError(err));
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <section
      aria-labelledby="dnc-heading"
      className="space-y-3 rounded-lg border border-border bg-card p-4 sm:p-5"
    >
      <div className="space-y-1">
        <h2 id="dnc-heading" className="text-lg font-semibold tracking-tight text-foreground">
          Do not contact
        </h2>
        <p className="text-sm text-muted-foreground">
          Current status:{" "}
          <span className={client.doNotContact ? "font-semibold text-destructive" : "font-medium text-foreground"}>
            {client.doNotContact ? "Do not contact — calls and outreach blocked" : "Contact allowed"}
          </span>
          {client.doNotContactReason ? ` · Reason: ${client.doNotContactReason}` : ""}
        </p>
        <p className="text-xs text-muted-foreground">
          Editing client details never removes this flag. Every change requires a reason and an
          explicit confirmation, and is recorded in the client activity log.
        </p>
      </div>

      {error ? (
        <div
          role="alert"
          className="space-y-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
        >
          <p>{error}</p>
          {stale ? (
            <Button variant="outline" size="none"
              type="button"
              onClick={onReload}
              className="min-h-9 rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted"
            >
              Reload latest
            </Button>
          ) : null}
        </div>
      ) : null}

      <form onSubmit={submit} className="space-y-3">
        <label htmlFor="dnc-flag" className="flex items-start gap-2 text-sm font-medium text-foreground">
          <input
            id="dnc-flag"
            type="checkbox"
            checked={doNotContact}
            disabled={pending}
            onChange={(event) => {
              setDoNotContact(event.target.checked);
              setConfirmed(false);
              setError("");
            }}
            className="mt-0.5 h-4 w-4 rounded border-border"
          />
          Do not contact (blocks call initiation and outreach actions)
        </label>
        <div className="space-y-1">
          <label htmlFor="dnc-reason" className="block text-sm font-medium text-foreground">
            Reason (required for any change)
          </label>
          <Textarea
            id="dnc-reason"
            rows={2}
            value={reason}
            maxLength={1000}
            disabled={pending}
            onChange={(event) => {
              setReason(event.target.value);
              setConfirmed(false);
              setError("");
            }}
            className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>
        <label htmlFor="dnc-confirm" className="flex items-start gap-2 text-sm text-foreground">
          <input
            id="dnc-confirm"
            type="checkbox"
            checked={confirmed}
            disabled={pending || !changed}
            onChange={(event) => setConfirmed(event.target.checked)}
            className="mt-0.5 h-4 w-4 rounded border-border"
          />
          I confirm this do-not-contact change and the reason recorded above.
        </label>
        <Button variant="outline" size="none"
          type="submit"
          disabled={pending || !changed || !reason.trim() || !confirmed}
          className="min-h-9 rounded-md border border-destructive/50 bg-background px-3 py-1.5 text-sm font-medium text-destructive hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
        >
          {pending ? "Saving…" : "Save do-not-contact change"}
        </Button>
      </form>
    </section>
  );
}
