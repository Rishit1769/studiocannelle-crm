"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useState } from "react";
import type { SavedViewResponse } from "@/server/services/clients/saved-views";

export function SavedViewsBar({
  views,
  appliedViewId,
  viewName,
  onViewNameChange,
  loading,
  error,
  notice,
  busy,
  onApply,
  onCreate,
  onUpdate,
  onDelete,
  onRefresh,
}: {
  views: SavedViewResponse[];
  appliedViewId: string | null;
  viewName: string;
  onViewNameChange: (value: string) => void;
  loading: boolean;
  error: string;
  notice: string;
  busy: boolean;
  onApply: (view: SavedViewResponse) => void;
  onCreate: () => void;
  onUpdate: () => void;
  onDelete: () => void;
  onRefresh: () => void;
}) {
  const deleteTarget = views.find((view) => view.id === appliedViewId) ?? null;
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const confirmingDelete = Boolean(appliedViewId && confirmDeleteId === appliedViewId);

  return (
    <section
      aria-label="Saved views"
      className="space-y-3 rounded-lg border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold text-foreground">Saved views</h2>
        {loading ? <span className="text-xs text-muted-foreground">Loading…</span> : null}
        {!loading && views.length === 0 ? (
          <span className="text-xs text-muted-foreground">
            No personal saved views yet. Set filters or columns, then save one below.
          </span>
        ) : null}
      </div>

      {views.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {views.map((view) => {
            const active = view.id === appliedViewId;
            return (
              <Button size="none"
                key={view.id}
                type="button"
                aria-pressed={active}
                onClick={() => onApply(view)}
                className={`min-h-9 rounded-md border px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  active
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-background text-foreground hover:bg-muted"
                }`}
              >
                {view.name}
              </Button>
            );
          })}
        </div>
      ) : null}

      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-48 flex-1 space-y-1 sm:max-w-xs">
          <label htmlFor="saved-view-name" className="block text-xs font-medium text-foreground">
            Saved view name
          </label>
          <Input
            id="saved-view-name"
            type="text"
            value={viewName}
            maxLength={120}
            onChange={(event) => onViewNameChange(event.target.value)}
            placeholder="e.g. My hot follow-ups"
            className="min-h-9 w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>
        <Button variant="outline" size="none"
          type="button"
          disabled={busy}
          onClick={onCreate}
          className="min-h-9 rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
        >
          Save as new view
        </Button>
        {appliedViewId ? (
          <>
            <Button variant="outline" size="none"
              type="button"
              disabled={busy}
              onClick={onUpdate}
              className="min-h-9 rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            >
              Update view
            </Button>
            {confirmingDelete ? (
              <>
                <Button variant="unstyled" size="none"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setConfirmDeleteId(null);
                    onDelete();
                  }}
                  className="min-h-9 rounded-md bg-destructive px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                >
                  Confirm delete
                </Button>
                <Button variant="outline" size="none"
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmDeleteId(null)}
                  className="min-h-9 rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                >
                  Cancel
                </Button>
              </>
            ) : (
              <Button variant="outline" size="none"
                type="button"
                disabled={busy}
                onClick={() => setConfirmDeleteId(appliedViewId)}
                className="min-h-9 rounded-md border border-destructive/50 px-3 py-1.5 text-sm font-medium text-destructive hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
              >
                {deleteTarget ? `Delete ${deleteTarget.name}` : "Delete view"}
              </Button>
            )}
          </>
        ) : null}
      </div>

      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          <span>{error}</span>
          <Button variant="outline" size="none"
            type="button"
            onClick={onRefresh}
            className="rounded-md border border-border px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted"
          >
            Retry
          </Button>
        </div>
      ) : null}
      {notice ? (
        <p role="status" className="text-sm text-muted-foreground">
          {notice}
        </p>
      ) : null}
    </section>
  );
}
