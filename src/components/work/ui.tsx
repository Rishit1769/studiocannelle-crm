"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { DateTime } from "luxon";
import { clientSend, describeClientApiError } from "@/components/clients/api";
import { usePolling } from "@/components/calls/usePolling";

export const API = "/api/work";

export const inputClass =
  "w-full rounded-md border border-border bg-card px-2.5 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60";
export const buttonClass =
  "inline-flex items-center justify-center gap-1.5 rounded-md border border-border bg-card px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60";
export const primaryClass =
  "inline-flex items-center justify-center rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60";

export function useLive<T>(url: string | null, intervalMs = 8000) {
  return usePolling<T>(url, { realtime: true, intervalMs });
}

export type Member = { id: string; name: string };
export type Options = {
  members: Member[];
  clients: { id: string; brandName: string; clientCode: string }[];
  projects: { id: string; name: string }[];
  services: { id: string; key: string; name: string }[];
};

export function useOptions() {
  return usePolling<Options>(`${API}/options`, { intervalMs: 60_000 }).data;
}

/** Runs one mutation at a time and surfaces its failure. */
export function useAction(onDone?: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  async function run(action: () => Promise<unknown>, success = "Saved.") {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await action();
      setMessage(success);
      onDone?.();
      return true;
    } catch (caught) {
      setError(describeClientApiError(caught));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, message, run, setError };
}

export const send = <T,>(path: string, method: "POST" | "PUT" | "PATCH" | "DELETE", body?: unknown) =>
  clientSend<T>(`${API}/${path}`, method, body);

export function Status({ error, message }: { error?: string | null; message?: string | null }) {
  return (
    <div aria-live="polite">
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : message ? (
        <p className="text-sm text-success">{message}</p>
      ) : null}
    </div>
  );
}

export function Loading({ error }: { error?: string | null }) {
  if (error) return <Status error={error} />;
  return (
    <div role="status" className="space-y-2">
      <span className="sr-only">Loading</span>
      {[0, 1, 2].map((i) => (
        <div key={i} className="h-12 animate-pulse rounded-lg bg-muted" />
      ))}
    </div>
  );
}

export const Empty = ({ children }: { children: ReactNode }) => (
  <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">{children}</p>
);

export function PageHeader({ title, hint, children }: { title: string; hint?: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {hint ? <p className="text-sm text-muted-foreground">{hint}</p> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

/** Native modal dialog: focus trapping and Escape come from the platform. */
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement | null>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className="m-auto max-h-[90vh] w-[min(40rem,94vw)] overflow-y-auto rounded-lg border border-border bg-card p-0 text-foreground backdrop:bg-black/40"
    >
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <h2 className="text-base font-semibold">{title}</h2>
        <button type="button" onClick={onClose} className={buttonClass}>
          Close
        </button>
      </div>
      <div className="space-y-4 p-4">{children}</div>
    </dialog>
  );
}

export const toLocalInput = (iso: string | null | undefined, zone: string) =>
  iso ? DateTime.fromISO(iso, { zone }).toFormat("yyyy-MM-dd'T'HH:mm") : "";

export const fromLocalInput = (value: string, zone: string) =>
  value ? DateTime.fromISO(value, { zone }).toUTC().toISO() : null;

export const formatWhen = (iso: string | null | undefined, zone: string) =>
  iso ? DateTime.fromISO(iso, { zone }).toFormat("d LLL yyyy, HH:mm") : "—";

export const humanize = (value: string) =>
  value.charAt(0) + value.slice(1).toLowerCase().replaceAll("_", " ");

export async function uploadWorkFile(parent: "taskId" | "proposalId" | "projectId", id: string, file: File) {
  const form = new FormData();
  form.set(parent, id);
  form.set("file", file);
  const response = await fetch("/api/work-files", { method: "POST", body: form, credentials: "same-origin" });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(payload?.error ?? "Upload failed.");
  }
}

export function Files({
  parent,
  id,
  files,
  onChange,
}: {
  parent: "taskId" | "proposalId" | "projectId";
  id: string;
  files: { id: string; name: string; sizeBytes: number }[];
  onChange: () => void;
}) {
  const action = useAction(onChange);
  return (
    <section aria-label="Files" className="space-y-2">
      <h3 className="text-sm font-semibold">Private files</h3>
      <ul className="space-y-1">
        {files.map((file) => (
          <li key={file.id} className="text-sm">
            <a className="underline" href={`/api/work-files/${file.id}`}>
              {file.name}
            </a>{" "}
            <span className="text-xs text-muted-foreground">{Math.ceil(file.sizeBytes / 1024)} KB</span>
          </li>
        ))}
      </ul>
      <Field label="Attach a file (max 10 MiB)">
        <input
          type="file"
          disabled={action.busy}
          className="text-sm"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void action.run(() => uploadWorkFile(parent, id, file), "Uploaded.");
          }}
        />
      </Field>
      <Status error={action.error} message={action.message} />
    </section>
  );
}

export function ChecklistEditor({
  items,
  addPath,
  onChange,
}: {
  items: { id: string; label: string; checked: boolean }[];
  addPath: string;
  onChange: () => void;
}) {
  const [label, setLabel] = useState("");
  const action = useAction(onChange);
  const done = items.filter((item) => item.checked).length;
  return (
    <section aria-label="Checklist" className="space-y-2">
      <h3 className="text-sm font-semibold">
        Checklist{" "}
        <span className="font-normal text-muted-foreground">
          {done}/{items.length}
        </span>
      </h3>
      <ul className="space-y-1">
        {items.map((item) => (
          <li key={item.id} className="flex items-center gap-2 text-sm">
            <label className="flex flex-1 items-center gap-2">
              <input
                type="checkbox"
                checked={item.checked}
                disabled={action.busy}
                onChange={(event) =>
                  void action.run(() => send(`checklist/${item.id}`, "PATCH", { checked: event.target.checked }))
                }
              />
              <span className={item.checked ? "text-muted-foreground line-through" : ""}>{item.label}</span>
            </label>
            <button
              type="button"
              className="text-xs text-muted-foreground underline"
              aria-label={`Remove ${item.label}`}
              onClick={() => void action.run(() => send(`checklist/${item.id}`, "DELETE"))}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (label.trim()) void action.run(() => send(addPath, "POST", { label })).then((ok) => ok && setLabel(""));
        }}
      >
        <input aria-label="New checklist item" value={label} onChange={(e) => setLabel(e.target.value)} className={inputClass} />
        <button className={buttonClass} disabled={action.busy}>
          Add
        </button>
      </form>
      <Status error={action.error} />
    </section>
  );
}
