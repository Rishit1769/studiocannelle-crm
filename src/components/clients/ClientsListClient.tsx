"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  CLIENT_STAGES,
  PRIORITIES,
  type ClientTableColumn,
} from "@/lib/validation/clients/constants";
import type {
  ClientDetail,
  ClientListResponse,
  ClientSummary,
  OwnerSummary,
} from "@/server/services/clients";
import type { SavedViewResponse } from "@/server/services/clients/saved-views";
import {
  ALL_COLUMNS,
  CLIENT_SORT_VALUES,
  CLIENT_VIEW_OPTIONS,
  COLUMN_LABELS,
  DEFAULT_COLUMN_VISIBILITY,
  isValidPriority,
  isValidStage,
  priorityLabel,
  stageLabel,
} from "./format";
import {
  ClientApiError,
  clientGet,
  clientSend,
  describeClientApiError,
  isStaleVersionError,
} from "./api";
import { ClientsTable } from "./ClientsTable";
import { SavedViewsBar } from "./SavedViewsBar";

export type ClientListQueryState = {
  view: string;
  search: string;
  stage: string;
  ownerId: string;
  priority: string;
  sort: string;
  order: "asc" | "desc";
  page: number;
};

const PAGE_SIZE = 20;

export function ClientsListClient({
  initialQuery,
  initialTimeZone,
}: {
  initialQuery: ClientListQueryState;
  initialTimeZone: string;
}) {
  const [query, setQuery] = useState<ClientListQueryState>(initialQuery);
  const [searchDraft, setSearchDraft] = useState(initialQuery.search);
  const [items, setItems] = useState<ClientSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(0);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState("");
  const [refreshToken, setRefreshToken] = useState(0);
  const [visibility, setVisibility] = useState<Record<ClientTableColumn, boolean>>({
    ...DEFAULT_COLUMN_VISIBILITY,
  });
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [members, setMembers] = useState<OwnerSummary[]>([]);

  const [savedViews, setSavedViews] = useState<SavedViewResponse[]>([]);
  const [savedLoading, setSavedLoading] = useState(true);
  const [savedError, setSavedError] = useState("");
  const [savedNotice, setSavedNotice] = useState("");
  const [savedBusy, setSavedBusy] = useState(false);
  const [appliedViewId, setAppliedViewId] = useState<string | null>(null);
  const [savedName, setSavedName] = useState("");

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      setListError("");
      try {
        const params = new URLSearchParams();
        params.set("page", String(query.page));
        params.set("pageSize", String(PAGE_SIZE));
        params.set("sort", query.sort);
        params.set("order", query.order);
        params.set("view", query.view);
        if (query.search) params.set("search", query.search);
        if (query.stage) params.set("stage", query.stage);
        if (query.ownerId) params.set("ownerId", query.ownerId);
        if (query.priority) params.set("priority", query.priority);
        const data = await clientGet<ClientListResponse>(
          `/api/clients?${params.toString()}`,
        );
        setItems(Array.isArray(data.items) ? data.items : []);
        setTotal(Number(data.total ?? 0));
        setTotalPages(Number(data.totalPages ?? 0));
      } catch (error) {
        if (!silent) {
          setListError(describeClientApiError(error));
          setItems([]);
        } else {
          setListError(describeClientApiError(error));
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [query],
  );

  useEffect(() => {
    const handle = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(handle);
  }, [load, refreshToken]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams();
    if (query.view && query.view !== "all") params.set("view", query.view);
    if (query.search) params.set("search", query.search);
    if (query.stage) params.set("stage", query.stage);
    if (query.ownerId) params.set("ownerId", query.ownerId);
    if (query.priority) params.set("priority", query.priority);
    if (query.sort !== "createdAt") params.set("sort", query.sort);
    if (query.order !== "desc") params.set("order", query.order);
    if (query.page > 1) params.set("page", String(query.page));
    const qs = params.toString();
    const search = qs ? `?${qs}` : "";
    if (window.location.pathname === "/clients" && window.location.search !== search) {
      window.history.replaceState(null, "", qs ? `/clients?${qs}` : "/clients");
    }
  }, [query]);

  useEffect(() => {
    const draft = searchDraft.trim();
    if (draft === query.search) return;
    const handle = window.setTimeout(() => {
      setQuery((current) =>
        current.search === draft ? current : { ...current, search: draft, page: 1 },
      );
    }, 300);
    return () => window.clearTimeout(handle);
  }, [searchDraft, query.search]);

  const loadMembers = useCallback(async () => {
    try {
      const res = await clientGet<{ members: OwnerSummary[]; defaultOwnerId: string | null }>(
        "/api/clients/members",
      );
      setMembers(Array.isArray(res.members) ? res.members : []);
    } catch {
      // Owner filter still works with owners discovered from loaded rows.
    }
  }, []);

  const loadSavedViews = useCallback(async () => {
    setSavedLoading(true);
    setSavedError("");
    try {
      const res = await clientGet<{ views: SavedViewResponse[] }>("/api/clients/saved-views");
      setSavedViews(Array.isArray(res.views) ? res.views : []);
    } catch (error) {
      setSavedError(describeClientApiError(error));
    } finally {
      setSavedLoading(false);
    }
  }, []);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      void loadMembers();
      void loadSavedViews();
    }, 0);
    return () => window.clearTimeout(handle);
  }, [loadMembers, loadSavedViews]);

  const ownerOptions = useMemo(() => {
    const map = new Map<string, OwnerSummary>();
    for (const member of members) map.set(member.id, member);
    for (const item of items) {
      if (!map.has(item.owner.id)) map.set(item.owner.id, item.owner);
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [members, items]);

  function setFilter(patch: Partial<ClientListQueryState>) {
    setQuery((current) => ({ ...current, ...patch, page: 1 }));
    setNotice("");
  }

  function handleClearFilters() {
    setQuery({
      view: "all",
      search: "",
      stage: "",
      ownerId: "",
      priority: "",
      sort: "createdAt",
      order: "desc",
      page: 1,
    });
    setSearchDraft("");
    setVisibility({ ...DEFAULT_COLUMN_VISIBILITY });
    setAppliedViewId(null);
    setSavedName("");
    setSavedNotice("");
    setSavedError("");
    setEditingId(null);
    setSelectedIds(new Set());
    setNotice("");
  }

  function toggleColumn(key: ClientTableColumn) {
    setVisibility((current) => ({ ...current, [key]: !current[key] }));
  }

  const handleToggleSelect = useCallback((id: string, checked: boolean) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const handleToggleSelectAll = useCallback(
    (checked: boolean) => {
      setSelectedIds((current) => {
        const next = new Set(current);
        for (const item of items) {
          if (checked) next.add(item.id);
          else next.delete(item.id);
        }
        return next;
      });
    },
    [items],
  );

  const handleInlineSaved = useCallback(
    (updated: ClientDetail) => {
      setEditingId(null);
      setItems((current) =>
        current.map((item) => (item.id === updated.id ? updated : item)),
      );
      setNotice(`${updated.brandName} updated.`);
      void load(true);
    },
    [load],
  );

  const handleReload = useCallback(() => {
    setEditingId(null);
    setNotice("Latest data loaded.");
    setRefreshToken((token) => token + 1);
  }, []);

  function buildViewFilters(): Record<string, string> {
    const filters: Record<string, string> = {};
    if (query.search) filters.search = query.search;
    if (query.stage) filters.stage = query.stage;
    if (query.ownerId) filters.ownerId = query.ownerId;
    if (query.priority) filters.priority = query.priority;
    if (query.view) filters.view = query.view;
    return filters;
  }

  function buildViewColumns() {
    return ALL_COLUMNS.map((key) => ({ key, visible: visibility[key] }));
  }

  async function handleCreateSavedView() {
    const name = savedName.trim();
    if (!name) {
      setSavedError("Enter a name for the saved view.");
      setSavedNotice("");
      return;
    }
    setSavedBusy(true);
    setSavedError("");
    setSavedNotice("");
    try {
      const res = await clientSend<{ view: SavedViewResponse }>(
        "/api/clients/saved-views",
        "POST",
        {
          name,
          filters: buildViewFilters(),
          columns: buildViewColumns(),
          sort: { by: query.sort, order: query.order },
        },
      );
      setSavedViews((current) =>
        [...current.filter((view) => view.id !== res.view.id), res.view].sort((a, b) =>
          a.name.localeCompare(b.name),
        ),
      );
      setAppliedViewId(res.view.id);
      setSavedName(res.view.name);
      setSavedNotice(`Saved view "${res.view.name}" created.`);
    } catch (error) {
      setSavedError(describeClientApiError(error));
    } finally {
      setSavedBusy(false);
    }
  }

  async function handleUpdateSavedView() {
    if (!appliedViewId) return;
    const name = savedName.trim();
    if (!name) {
      setSavedError("Enter a name for the saved view.");
      setSavedNotice("");
      return;
    }
    const applied = savedViews.find((view) => view.id === appliedViewId);
    if (!applied) {
      setSavedError("This saved view no longer exists. Refresh saved views and try again.");
      setSavedNotice("");
      return;
    }
    setSavedBusy(true);
    setSavedError("");
    setSavedNotice("");
    try {
      const res = await clientSend<{ view: SavedViewResponse }>(
        `/api/clients/saved-views/${encodeURIComponent(appliedViewId)}`,
        "PATCH",
        {
          expectedUpdatedAt: applied.updatedAt,
          name,
          filters: buildViewFilters(),
          columns: buildViewColumns(),
          sort: { by: query.sort, order: query.order },
        },
      );
      setSavedViews((list) =>
        list
          .map((view) => (view.id === res.view.id ? res.view : view))
          .sort((a, b) => a.name.localeCompare(b.name)),
      );
      setSavedName(res.view.name);
      setSavedNotice(`Saved view "${res.view.name}" updated.`);
    } catch (error) {
      if (isStaleVersionError(error)) {
        await loadSavedViews();
        setSavedError(
          "This saved view was changed elsewhere. The latest saved views are loaded; review and update again.",
        );
      } else if (error instanceof ClientApiError && error.status === 404) {
        await loadSavedViews();
        setSavedError("This saved view no longer exists. Refresh saved views and try again.");
      } else {
        setSavedError(describeClientApiError(error));
      }
    } finally {
      setSavedBusy(false);
    }
  }

  async function handleDeleteSavedView() {
    if (!appliedViewId) return;
    const applied = savedViews.find((view) => view.id === appliedViewId);
    if (!applied) {
      setSavedError("This saved view no longer exists. Refresh saved views and try again.");
      setSavedNotice("");
      return;
    }
    setSavedBusy(true);
    setSavedError("");
    setSavedNotice("");
    try {
      await clientSend<{ ok: true }>(
        `/api/clients/saved-views/${encodeURIComponent(appliedViewId)}`,
        "DELETE",
        { expectedUpdatedAt: applied.updatedAt },
      );
      setSavedViews((list) => list.filter((view) => view.id !== appliedViewId));
      setAppliedViewId(null);
      setSavedName("");
      setSavedNotice("Saved view deleted.");
    } catch (error) {
      if (isStaleVersionError(error)) {
        await loadSavedViews();
        setSavedError(
          "This saved view was changed elsewhere. The latest saved views are loaded; review and delete again.",
        );
      } else if (error instanceof ClientApiError && error.status === 404) {
        await loadSavedViews();
        setAppliedViewId(null);
        setSavedError("This saved view no longer exists. Refresh saved views and try again.");
      } else {
        setSavedError(describeClientApiError(error));
      }
    } finally {
      setSavedBusy(false);
    }
  }

  function handleApplySavedView(view: SavedViewResponse) {
    const rawFilters = (view.filters ?? {}) as Record<string, unknown>;
    const pick = (key: string) =>
      typeof rawFilters[key] === "string" ? (rawFilters[key] as string) : "";
    const viewRaw = pick("view");
    const viewValue = CLIENT_VIEW_OPTIONS.some((option) => option.value === viewRaw)
      ? viewRaw
      : "all";
    const stageRaw = pick("stage");
    const stage = isValidStage(stageRaw) ? stageRaw : "";
    const priorityRaw = pick("priority");
    const priority = isValidPriority(priorityRaw) ? priorityRaw : "";
    const ownerId = pick("ownerId");
    const search = pick("search");
    const rawSort = (view.sort ?? {}) as Record<string, unknown>;
    const by =
      typeof rawSort.by === "string" &&
      (CLIENT_SORT_VALUES as readonly string[]).includes(rawSort.by)
        ? rawSort.by
        : "createdAt";
    const orderValue: "asc" | "desc" = rawSort.order === "asc" ? "asc" : "desc";

    const nextVisibility: Record<ClientTableColumn, boolean> = {
      ...DEFAULT_COLUMN_VISIBILITY,
    };
    if (Array.isArray(view.columns)) {
      for (const entry of view.columns) {
        if (!entry || typeof entry !== "object") continue;
        const key = (entry as { key?: unknown }).key;
        const visible = (entry as { visible?: unknown }).visible;
        if (
          typeof key === "string" &&
          (ALL_COLUMNS as string[]).includes(key) &&
          typeof visible === "boolean"
        ) {
          nextVisibility[key as ClientTableColumn] = visible;
        }
      }
    }

    setQuery({ view: viewValue, search, stage, ownerId, priority, sort: by, order: orderValue, page: 1 });
    setSearchDraft(search);
    setVisibility(nextVisibility);
    setAppliedViewId(view.id);
    setSavedName(view.name);
    setSavedNotice(`Applied saved view "${view.name}".`);
    setSavedError("");
    setEditingId(null);
  }

  function buildExportHref(scope: "selected" | "filtered" | "workspace"): string {
    const params = new URLSearchParams({ scope });
    params.set("sort", query.sort);
    params.set("order", query.order);
    if (scope === "selected") {
      params.set("ids", [...selectedIds].join(","));
    } else if (scope === "filtered") {
      params.set("view", query.view || "all");
      if (query.search) params.set("search", query.search);
      if (query.stage) params.set("stage", query.stage);
      if (query.ownerId) params.set("ownerId", query.ownerId);
      if (query.priority) params.set("priority", query.priority);
    }
    return `/api/clients/export?${params.toString()}`;
  }

  const selectedCount = selectedIds.size;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">Clients</h1>
          <p className="text-sm text-muted-foreground">
            Leads and clients, requirements, follow-ups and ownership. Times shown in{" "}
            {initialTimeZone}.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            href="/clients/new"
            className="inline-flex min-h-9 items-center rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            New lead
          </Link>
          <Link
            href="/clients/import"
            className="inline-flex min-h-9 items-center rounded-md border border-border bg-card px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Import CSV
          </Link>
        </div>
      </div>

      <section
        aria-label="Filters and export"
        className="space-y-3 rounded-lg border border-border bg-card p-4"
      >
        <div className="flex flex-wrap gap-2" role="group" aria-label="Default views">
          {CLIENT_VIEW_OPTIONS.map((option) => {
            const active = query.view === option.value;
            return (
              <Button size="none"
                key={option.value}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter({ view: option.value })}
                className={`min-h-9 rounded-md border px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  active
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-background text-foreground hover:bg-muted"
                }`}
              >
                {option.label}
              </Button>
            );
          })}
        </div>

        <form
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            setFilter({ search: searchDraft.trim() });
          }}
          className="flex flex-wrap items-end gap-2"
        >
          <div className="min-w-52 flex-1 space-y-1">
            <label htmlFor="clients-search" className="block text-xs font-medium text-foreground">
              Search
            </label>
            <Input
              id="clients-search"
              type="search"
              value={searchDraft}
              onChange={(event) => setSearchDraft(event.target.value)}
              placeholder="Brand, client ID, contact, phone or email"
              className="min-h-9 w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="clients-stage" className="block text-xs font-medium text-foreground">
              Stage
            </label>
            <NativeSelect
              id="clients-stage"
              value={query.stage}
              onChange={(event) => setFilter({ stage: event.target.value })}
              className="min-h-9 rounded-md border border-border bg-background px-2.5 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="">All stages</option>
              {CLIENT_STAGES.map((stage) => (
                <option key={stage} value={stage}>
                  {stageLabel(stage)}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-1">
            <label htmlFor="clients-owner" className="block text-xs font-medium text-foreground">
              Owner
            </label>
            <NativeSelect
              id="clients-owner"
              value={query.ownerId}
              onChange={(event) => setFilter({ ownerId: event.target.value })}
              className="min-h-9 rounded-md border border-border bg-background px-2.5 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="">All owners</option>
              {ownerOptions.map((owner) => (
                <option key={owner.id} value={owner.id}>
                  {owner.name}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-1">
            <label htmlFor="clients-priority" className="block text-xs font-medium text-foreground">
              Priority
            </label>
            <NativeSelect
              id="clients-priority"
              value={query.priority}
              onChange={(event) => setFilter({ priority: event.target.value })}
              className="min-h-9 rounded-md border border-border bg-background px-2.5 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="">All priorities</option>
              {PRIORITIES.map((priority) => (
                <option key={priority} value={priority}>
                  {priorityLabel(priority)}
                </option>
              ))}
            </NativeSelect>
          </div>
          <Button variant="outline" size="none"
            type="submit"
            className="min-h-9 rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Search
          </Button>
          <Button variant="outline" size="none"
            type="button"
            onClick={handleClearFilters}
            className="min-h-9 rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Clear filters
          </Button>
        </form>

        <div className="flex flex-wrap items-start justify-between gap-3">
          <details className="text-sm">
            <summary className="min-h-9 cursor-pointer rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted">
              Column visibility
            </summary>
            <div className="mt-2 grid gap-1.5 rounded-md border border-border bg-background p-3 sm:grid-cols-2">
              {ALL_COLUMNS.map((column) => (
                <label
                  key={column}
                  htmlFor={`column-${column}`}
                  className="inline-flex items-center gap-2 text-xs text-foreground"
                >
                  <input
                    id={`column-${column}`}
                    type="checkbox"
                    checked={visibility[column]}
                    onChange={() => toggleColumn(column)}
                    className="h-4 w-4 rounded border-border"
                  />
                  {COLUMN_LABELS[column]}
                </label>
              ))}
            </div>
          </details>

          <div className="flex flex-wrap items-center gap-2">
            {selectedCount > 0 ? (
              <Button variant="unstyled" size="none"
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="text-xs font-medium text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Clear selection ({selectedCount})
              </Button>
            ) : null}
            {selectedCount > 0 ? (
              <a
                href={buildExportHref("selected")}
                className="inline-flex min-h-9 items-center rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Export selected ({selectedCount})
              </a>
            ) : (
              <Button variant="outline" size="none"
                type="button"
                disabled
                className="inline-flex min-h-9 items-center rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-muted-foreground opacity-60"
              >
                Export selected
              </Button>
            )}
            <a
              href={buildExportHref("filtered")}
              className="inline-flex min-h-9 items-center rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Export filtered
            </a>
            <a
              href={buildExportHref("workspace")}
              className="inline-flex min-h-9 items-center rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Export workspace
            </a>
          </div>
        </div>
      </section>

      <SavedViewsBar
        views={savedViews}
        appliedViewId={appliedViewId}
        viewName={savedName}
        onViewNameChange={setSavedName}
        loading={savedLoading}
        error={savedError}
        notice={savedNotice}
        busy={savedBusy}
        onApply={handleApplySavedView}
        onCreate={() => void handleCreateSavedView()}
        onUpdate={() => void handleUpdateSavedView()}
        onDelete={() => void handleDeleteSavedView()}
        onRefresh={() => void loadSavedViews()}
      />

      {notice ? (
        <p role="status" className="text-sm text-muted-foreground">
          {notice}
        </p>
      ) : null}

      {listError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
        >
          <span>{listError}</span>
          <Button variant="outline" size="none"
            type="button"
            onClick={() => setRefreshToken((token) => token + 1)}
            className="rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
          >
            Retry
          </Button>
        </div>
      ) : null}

      {loading && items.length === 0 ? (
        <div
          role="status"
          className="rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground"
        >
          Loading clients…
        </div>
      ) : null}

      {!loading && !listError && items.length === 0 ? (
        <div className="space-y-2 rounded-lg border border-dashed border-border bg-card p-6 text-sm text-muted-foreground">
          <p>No clients match these filters.</p>
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="outline" size="none"
              type="button"
              onClick={handleClearFilters}
              className="min-h-9 rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted"
            >
              Clear filters
            </Button>
            <Link
              href="/clients/new"
              className="font-medium text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Add a lead
            </Link>
          </div>
        </div>
      ) : null}

      {!listError && items.length > 0 ? (
        <div className={loading ? "opacity-70 transition-opacity" : undefined}>
          {loading ? (
            <p role="status" className="mb-2 text-xs text-muted-foreground">
              Updating clients…
            </p>
          ) : null}
          <ClientsTable
            items={items}
            timeZone={initialTimeZone}
            visibility={visibility}
            sort={query.sort}
            order={query.order}
            onSortChange={(sort, order) => {
              setQuery((current) => ({ ...current, sort, order }));
              setNotice("");
            }}
            selectedIds={selectedIds}
            onToggleSelect={handleToggleSelect}
            onToggleSelectAll={handleToggleSelectAll}
            editingId={editingId}
            onStartEdit={setEditingId}
            onCancelEdit={() => setEditingId(null)}
            onInlineSaved={handleInlineSaved}
            onReload={handleReload}
          />
        </div>
      ) : null}

      {total > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
          <p className="text-muted-foreground" aria-live="polite">
            {total} {total === 1 ? "client" : "clients"} · Page {query.page} of {totalPages}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="none"
              type="button"
              disabled={query.page <= 1 || loading}
              onClick={() => setQuery((current) => ({ ...current, page: Math.max(1, current.page - 1) }))}
              className="min-h-9 rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            >
              Previous
            </Button>
            <Button variant="outline" size="none"
              type="button"
              disabled={query.page >= totalPages || loading || totalPages === 0}
              onClick={() => setQuery((current) => ({ ...current, page: current.page + 1 }))}
              className="min-h-9 rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            >
              Next
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
