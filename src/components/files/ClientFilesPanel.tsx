"use client";

import { retentionDays } from "@/lib/workspace-general";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  ATTACHMENT_ACCEPT,
  ATTACHMENT_ALLOWED_TYPES_LABEL,
  ALLOWED_ATTACHMENT_MIME_TYPES,
  MAX_ATTACHMENT_BYTES,
  formatAttachmentSize,
  isAllowedAttachmentMimeType,
} from "./constants";

export type ClientAttachmentItem = {
  id: string;
  clientId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  version: number;
  createdAt: string;
  updatedAt: string;
  uploadedBy: { id: string; name: string } | null;
};

type AttachmentListResponse = {
  items: ClientAttachmentItem[];
  total: number;
};

type ApiError = { error?: unknown; code?: unknown };

function errorMessage(data: ApiError, fallback: string): string {
  return typeof data.error === "string" && data.error ? data.error : fallback;
}

function formatUploadedAt(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
}

export function ClientFilesPanel({ clientId }: { clientId: string }) {
  const headingId = useId();
  const helpId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [items, setItems] = useState<ClientAttachmentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState("");
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [uploading, setUploading] = useState(false);
  const [pendingTrashId, setPendingTrashId] = useState<string | null>(null);
  const [confirmTrashId, setConfirmTrashId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setListError("");
    try {
      const response = await fetch(
        `/api/attachments?clientId=${encodeURIComponent(clientId)}`,
        { credentials: "same-origin", cache: "no-store" },
      );
      const data = (await response.json().catch(() => ({}))) as Partial<AttachmentListResponse> &
        ApiError;
      if (!response.ok) {
        setListError(errorMessage(data, "Unable to load files."));
        return;
      }
      setItems(Array.isArray(data.items) ? data.items : []);
    } catch {
      setListError("Unable to load files right now.");
    } finally {
      setLoading(false);
    }
  }, [clientId]);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(handle);
  }, [load]);

  async function handleUpload(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setActionError("");
    setNotice("");
    const input = fileInputRef.current;
    const file = input?.files?.[0];
    if (!file) {
      setActionError("Choose a file to upload.");
      return;
    }
    if (file.size <= 0) {
      setActionError("The selected file is empty.");
      return;
    }
    if (file.size > MAX_ATTACHMENT_BYTES) {
      setActionError("Attachments are limited to 10 MiB.");
      return;
    }
    if (!isAllowedAttachmentMimeType(file.type)) {
      setActionError(`Unsupported file type. Allowed: ${ALLOWED_ATTACHMENT_MIME_TYPES.join(", ")}.`);
      return;
    }

    setUploading(true);
    try {
      const form = new FormData();
      form.set("clientId", clientId);
      form.set("file", file);
      const response = await fetch("/api/attachments", {
        method: "POST",
        credentials: "same-origin",
        body: form,
      });
      const data = (await response.json().catch(() => ({}))) as ApiError;
      if (!response.ok) {
        setActionError(errorMessage(data, "Unable to upload the file."));
        return;
      }
      setNotice(`Uploaded ${file.name}.`);
      if (input) input.value = "";
      await load();
    } catch {
      setActionError("Unable to upload the file right now.");
    } finally {
      setUploading(false);
    }
  }

  async function handleTrash(item: ClientAttachmentItem) {
    setActionError("");
    setNotice("");
    setPendingTrashId(item.id);
    try {
      const response = await fetch("/api/trash/soft-delete", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entityType: "Attachment",
          entityId: item.id,
          expectedVersion: item.version,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as ApiError;
      if (!response.ok) {
        setActionError(errorMessage(data, "Unable to move the file to Trash."));
        return;
      }
      setConfirmTrashId(null);
      setNotice(`${item.name} moved to Trash. It can be restored for ${retentionDays()} days.`);
      await load();
    } catch {
      setActionError("Unable to move the file to Trash right now.");
    } finally {
      setPendingTrashId(null);
    }
  }

  return (
    <section aria-labelledby={headingId} className="space-y-4 rounded-lg border p-4">
      <div className="space-y-1">
        <h2 id={headingId} className="text-lg font-semibold">
          Files
        </h2>
        <p id={helpId} className="text-muted-foreground text-sm">
          Private client attachments. Allowed: {ATTACHMENT_ALLOWED_TYPES_LABEL}. Files moved to
          Trash are retained for {retentionDays()} days.
        </p>
      </div>

      <form onSubmit={(event) => void handleUpload(event)} className="space-y-2">
        <label htmlFor="client-files-upload" className="block text-sm font-medium">
          Upload a file
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            ref={fileInputRef}
            id="client-files-upload"
            name="file"
            type="file"
            accept={ATTACHMENT_ACCEPT}
            aria-describedby={helpId}
            disabled={uploading}
            className="text-sm"
          />
          <Button size="none"
            type="submit"
            disabled={uploading}
            className="bg-primary text-primary-foreground rounded-md px-3 py-1.5 text-xs font-medium disabled:opacity-60"
          >
            {uploading ? "Uploading…" : "Upload"}
          </Button>
        </div>
      </form>

      {listError ? (
        <p role="alert" className="text-destructive text-sm">
          {listError}
        </p>
      ) : null}
      {actionError ? (
        <p role="alert" className="text-destructive text-sm">
          {actionError}
        </p>
      ) : null}
      <p role="status" aria-live="polite" className="text-sm">
        {notice}
      </p>

      {loading ? (
        <p className="text-muted-foreground text-sm">Loading files…</p>
      ) : items.length === 0 ? (
        <p className="text-muted-foreground text-sm">No files yet.</p>
      ) : (
        <ul className="space-y-2">
          {items.map((item) => {
            const trashing = pendingTrashId === item.id;
            const confirming = confirmTrashId === item.id;
            return (
              <li key={item.id} className="space-y-2 rounded-md border p-3 text-sm">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-1">
                    <p className="font-medium break-all">{item.name}</p>
                    <p className="text-muted-foreground text-xs">
                      {formatAttachmentSize(item.sizeBytes)} · {item.mimeType}
                      {item.uploadedBy ? ` · Uploaded by ${item.uploadedBy.name}` : ""} ·{" "}
                      {formatUploadedAt(item.createdAt)}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <a
                      href={`/api/attachments/${encodeURIComponent(item.id)}/download`}
                      className="rounded-md border px-3 py-1.5 text-xs font-medium"
                      aria-label={`Download ${item.name}`}
                    >
                      Download
                    </a>
                    <Button variant="outline" size="none"
                      type="button"
                      disabled={trashing}
                      aria-label={`Move ${item.name} to Trash`}
                      onClick={() => {
                        setActionError("");
                        setConfirmTrashId(item.id);
                      }}
                      className="border-destructive text-destructive rounded-md border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                    >
                      Move to Trash
                    </Button>
                  </div>
                </div>
                {confirming ? (
                  <div className="space-y-2 rounded-md border p-2">
                    <p className="text-xs">
                      Move {item.name} to Trash? It can be restored for {retentionDays()} days before permanent
                      deletion requires confirmation and your password.
                    </p>
                    <div className="flex gap-2">
                      <Button variant="unstyled" size="none"
                        type="button"
                        disabled={trashing}
                        onClick={() => void handleTrash(item)}
                        className="bg-destructive rounded-md px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                      >
                        {trashing ? "Moving…" : "Confirm move to Trash"}
                      </Button>
                      <Button variant="outline" size="none"
                        type="button"
                        disabled={trashing}
                        onClick={() => setConfirmTrashId(null)}
                        className="rounded-md border px-3 py-1.5 text-xs"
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
