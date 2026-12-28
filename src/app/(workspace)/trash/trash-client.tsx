"use client";

import { NativeSelect } from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCallback, useEffect, useState } from "react";
import {
  formatDateTimeInTimeZone,
  resolveTrashTimeZone,
} from "@/lib/validation/trash/constants";

type TrashEntityType = "Client" | "Contact" | "CallLog" | "Comment" | "Attachment";

type TrashItem = {
  entityType: TrashEntityType;
  id: string;
  label: string;
  deletedAt: string;
  deletedBy: { id: string; name: string } | null;
  version: number;
  restorableUntil: string;
  expired: boolean;
  parentDeleted: boolean;
  restorable: boolean;
  restoreBlockedReason: "EXPIRED" | "PARENT_DELETED" | "PURGE_PENDING" | null;
  restoreWarning: string | null;
  permanentDeletion: {
    eligible: boolean;
    blockedReason: string | null;
    warning: string;
    confirmation: string;
  };
};

type TrashListResponse = {
  items: TrashItem[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  timezone?: string;
};

type ApiError = { error?: unknown; code?: unknown };

const ENTITY_TYPES: TrashEntityType[] = [
  "Client",
  "Contact",
  "CallLog",
  "Comment",
  "Attachment",
];

function formatDate(value: string, timeZone: string): string {
  return formatDateTimeInTimeZone(value, timeZone);
}

function errorMessage(data: ApiError, fallback: string): string {
  return typeof data.error === "string" ? data.error : fallback;
}

export function TrashClient() {
  const [items, setItems] = useState<TrashItem[]>([]);
  const [page, setPage] = useState(1);
  const [pageSize] = useState(20);
  const [typeFilter, setTypeFilter] = useState<"" | TrashEntityType>("");
  const [totalPages, setTotalPages] = useState(0);
  const [total, setTotal] = useState(0);
  const [timeZone, setTimeZone] = useState("Asia/Kolkata");
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState("");
  const [actionError, setActionError] = useState("");
  const [actionNotice, setActionNotice] = useState("");
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [restoreConfirmKey, setRestoreConfirmKey] = useState<string | null>(null);
  const [purgeKey, setPurgeKey] = useState<string | null>(null);
  const [confirmationText, setConfirmationText] = useState("");
  const [password, setPassword] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setListError("");
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
      if (typeFilter) params.set("type", typeFilter);
      const response = await fetch(`/api/trash?${params.toString()}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      const data = (await response.json().catch(() => ({}))) as Partial<TrashListResponse> &
        ApiError;
      if (!response.ok) {
        setListError(errorMessage(data, "Unable to load Trash."));
        return;
      }
      setItems(Array.isArray(data.items) ? data.items : []);
      setTotal(Number(data.total ?? 0));
      setTotalPages(Number(data.totalPages ?? 0));
      if (typeof data.timezone === "string") {
        setTimeZone(resolveTrashTimeZone(data.timezone));
      }
    } catch {
      setListError("Unable to load Trash right now.");
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, typeFilter]);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(handle);
  }, [load]);

  const itemKey = (item: { entityType: string; id: string }) => `${item.entityType}:${item.id}`;

  async function postAction(path: string, body: Record<string, unknown>): Promise<boolean> {
    setActionError("");
    setActionNotice("");
    try {
      const response = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(body),
      });
      const data = (await response.json().catch(() => ({}))) as ApiError;
      if (!response.ok) {
        setActionError(errorMessage(data, "Unable to complete the action."));
        return false;
      }
      return true;
    } catch {
      setActionError("Unable to complete the action right now.");
      return false;
    }
  }

  async function handleRestore(item: TrashItem) {
    const key = itemKey(item);
    setPendingKey(key);
    const ok = await postAction("/api/trash/restore", {
      entityType: item.entityType,
      entityId: item.id,
      expectedVersion: item.version,
    });
    setPendingKey(null);
    setRestoreConfirmKey(null);
    if (ok) {
      setActionNotice(`${item.entityType} restored.`);
      await load();
    }
  }

  async function handlePermanentDelete(item: TrashItem) {
    const key = itemKey(item);
    setPendingKey(key);
    const ok = await postAction("/api/trash/permanent-delete", {
      entityType: item.entityType,
      entityId: item.id,
      expectedVersion: item.version,
      confirmation: confirmationText,
      password,
    });
    setPendingKey(null);
    setPassword("");
    if (!ok) {
      // A failed attachment purge may have durably transitioned to
      // PURGE_PENDING; reload so the retry state and version are fresh.
      await load();
      return;
    }
    setPurgeKey(null);
    setConfirmationText("");
    setActionNotice(`${item.entityType} permanently deleted.`);
    await load();
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <label htmlFor="trash-type" className="text-sm font-medium">
            Record type
          </label>
          <NativeSelect
            id="trash-type"
            value={typeFilter}
            onChange={(event) => {
              setPage(1);
              setTypeFilter(event.target.value as "" | TrashEntityType);
            }}
            className="rounded-md border bg-background px-3 py-2 text-sm"
          >
            <option value="">All types</option>
            {ENTITY_TYPES.map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </NativeSelect>
        </div>
        <p className="text-muted-foreground text-sm">
          {total} {total === 1 ? "record" : "records"} in Trash
        </p>
      </div>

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
      {actionNotice ? (
        <p role="status" className="text-sm">
          {actionNotice}
        </p>
      ) : null}

      {loading ? (
        <p className="text-muted-foreground text-sm">Loading Trash…</p>
      ) : items.length === 0 ? (
        <p className="text-muted-foreground rounded-lg border p-4 text-sm">
          Trash is empty.
        </p>
      ) : (
        <ul className="space-y-3">
          {items.map((item) => {
            const key = itemKey(item);
            const pending = pendingKey === key;
            const purgeOpen = purgeKey === key;
            const restoreOpen = restoreConfirmKey === key;
            return (
              <li key={key} className="space-y-3 rounded-lg border p-4 text-sm">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-1">
                    <p className="font-medium">
                      <span className="bg-muted mr-2 rounded px-1.5 py-0.5 text-xs">
                        {item.entityType}
                      </span>
                      {item.label}
                    </p>
                    <p className="text-muted-foreground text-xs">
                      Deleted {formatDate(item.deletedAt, timeZone)}
                      {item.deletedBy ? ` by ${item.deletedBy.name}` : ""} · Restorable until{" "}
                      {formatDate(item.restorableUntil, timeZone)}
                    </p>
                    {item.expired ? (
                      <p className="text-destructive text-xs">{item.restoreWarning}</p>
                    ) : null}
                    {!item.expired && item.restoreWarning ? (
                      <p className="text-xs text-amber-700 dark:text-amber-400">
                        {item.restoreWarning}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" size="none"
                      type="button"
                      disabled={!item.restorable || pending}
                      onClick={() => {
                        setActionError("");
                        setRestoreConfirmKey(key);
                        setPurgeKey(null);
                      }}
                      className="rounded-md border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                    >
                      Restore
                    </Button>
                    <Button variant="outline" size="none"
                      type="button"
                      disabled={!item.permanentDeletion.eligible || pending}
                      onClick={() => {
                        setActionError("");
                        setPurgeKey(key);
                        setConfirmationText("");
                        setPassword("");
                        setRestoreConfirmKey(null);
                      }}
                      className="border-destructive text-destructive rounded-md border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                    >
                      Permanently delete
                    </Button>
                  </div>
                </div>

                {!item.permanentDeletion.eligible ? (
                  <p className="text-muted-foreground text-xs">
                    {item.permanentDeletion.warning}
                  </p>
                ) : null}

                {restoreOpen ? (
                  <div className="space-y-2 rounded-md border p-3">
                    <p>
                      Restore this {item.entityType.toLowerCase()}? Records independently deleted
                      under it stay in Trash.
                    </p>
                    <div className="flex gap-2">
                      <Button size="none"
                        type="button"
                        disabled={pending}
                        onClick={() => void handleRestore(item)}
                        className="bg-primary text-primary-foreground rounded-md px-3 py-1.5 text-xs font-medium disabled:opacity-60"
                      >
                        {pending ? "Restoring…" : "Confirm restore"}
                      </Button>
                      <Button variant="outline" size="none"
                        type="button"
                        disabled={pending}
                        onClick={() => setRestoreConfirmKey(null)}
                        className="rounded-md border px-3 py-1.5 text-xs"
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : null}

                {purgeOpen ? (
                  <div className="border-destructive/50 space-y-3 rounded-md border p-3">
                    <p className="font-medium">Permanent deletion warning</p>
                    <p className="text-destructive">{item.permanentDeletion.warning}</p>
                    <div className="space-y-1">
                      <label htmlFor={`confirm-${key}`} className="block text-xs font-medium">
                        Type <code>{item.permanentDeletion.confirmation}</code> to confirm
                      </label>
                      <Input
                        id={`confirm-${key}`}
                        type="text"
                        autoComplete="off"
                        value={confirmationText}
                        onChange={(event) => setConfirmationText(event.target.value)}
                        className="w-full rounded-md border bg-background px-3 py-2 text-sm"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor={`password-${key}`} className="block text-xs font-medium">
                        Your current password
                      </label>
                      <Input
                        id={`password-${key}`}
                        type="password"
                        autoComplete="current-password"
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        className="w-full rounded-md border bg-background px-3 py-2 text-sm"
                      />
                    </div>
                    <div className="flex gap-2">
                      <Button variant="unstyled" size="none"
                        type="button"
                        disabled={
                          pending ||
                          confirmationText.trim() !== item.permanentDeletion.confirmation ||
                          password.length === 0
                        }
                        onClick={() => void handlePermanentDelete(item)}
                        className="bg-destructive rounded-md px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                      >
                        {pending ? "Deleting…" : "Permanently delete"}
                      </Button>
                      <Button variant="outline" size="none"
                        type="button"
                        disabled={pending}
                        onClick={() => {
                          setPurgeKey(null);
                          setConfirmationText("");
                          setPassword("");
                        }}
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

      {totalPages > 1 ? (
        <div className="flex items-center justify-between gap-2 text-sm">
          <Button variant="outline" size="none"
            type="button"
            disabled={page <= 1 || loading}
            onClick={() => setPage((current) => Math.max(1, current - 1))}
            className="rounded-md border px-3 py-1.5 disabled:opacity-50"
          >
            Previous
          </Button>
          <span>
            Page {page} of {totalPages}
          </span>
          <Button variant="outline" size="none"
            type="button"
            disabled={page >= totalPages || loading}
            onClick={() => setPage((current) => current + 1)}
            className="rounded-md border px-3 py-1.5 disabled:opacity-50"
          >
            Next
          </Button>
        </div>
      ) : null}
    </div>
  );
}
