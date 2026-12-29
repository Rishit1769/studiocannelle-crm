"use client";

import { telHref } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Fragment, useMemo } from "react";
import Link from "next/link";
import {
  flexRender,
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
  type VisibilityState,
} from "@tanstack/react-table";
import type { ClientDetail, ClientSummary } from "@/server/services/clients";
import type { ClientTableColumn } from "@/lib/validation/clients/constants";
import {
  COLUMN_LABELS,
  CLIENT_SORT_VALUES,
  followUpStatus,
  followUpStatusLabel,
  formatCurrency,
  formatDateTime,
  priorityLabel,
  servicesSummary,
  stageLabel,
} from "./format";
import { ClientInlineEditor } from "./ClientInlineEditor";

const SORTABLE = new Set<string>(CLIENT_SORT_VALUES);

function stageBadgeClass(stage: string): string {
  switch (stage) {
    case "WON":
      return "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
    case "LOST":
      return "border-destructive/40 bg-destructive/10 text-destructive";
    case "NURTURE":
      return "border-violet-500/40 bg-violet-500/10 text-violet-700 dark:text-violet-300";
    default:
      return "border-border bg-muted text-foreground";
  }
}

function priorityBadgeClass(priority: string): string {
  if (priority === "HOT") {
    return "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300";
  }
  if (priority === "WARM") {
    return "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300";
  }
  return "border-border bg-muted text-muted-foreground";
}

function statusBadgeClass(status: string): string {
  if (status === "overdue") return "text-destructive font-medium";
  if (status === "today") return "text-amber-700 dark:text-amber-300 font-medium";
  return "text-muted-foreground";
}

function Badges({ client }: { client: ClientSummary }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <span
        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${stageBadgeClass(client.stage)}`}
      >
        {stageLabel(client.stage)}
      </span>
      <span
        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${priorityBadgeClass(client.priority)}`}
      >
        {priorityLabel(client.priority)}
      </span>
      {client.doNotContact ? (
        <span className="inline-flex items-center rounded-full border border-destructive/50 bg-destructive/10 px-2 py-0.5 text-[11px] font-semibold text-destructive">
          Do not contact
        </span>
      ) : null}
      {client.needsTeamInput ? (
        <span className="inline-flex items-center rounded-full border border-accent/40 bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-foreground">
          Needs team input
        </span>
      ) : null}
    </span>
  );
}

function FollowUpDate({
  client,
  timeZone,
}: {
  client: ClientSummary;
  timeZone: string;
}) {
  if (!client.nextActionAt) {
    return (
      <span className="text-muted-foreground">
        {client.nextAction ? client.nextAction : "—"}
      </span>
    );
  }
  const status = followUpStatus(client.nextActionAt, timeZone);
  return (
    <span className="inline-flex flex-col gap-0.5">
      <span className="whitespace-nowrap">{formatDateTime(client.nextActionAt, timeZone)}</span>
      {status ? (
        <span className={`text-[11px] ${statusBadgeClass(status)}`}>
          {followUpStatusLabel(status)}
        </span>
      ) : null}
    </span>
  );
}

export function ClientsTable({
  items,
  timeZone,
  visibility,
  sort,
  order,
  onSortChange,
  selectedIds,
  onToggleSelect,
  onToggleSelectAll,
  editingId,
  onStartEdit,
  onCancelEdit,
  onInlineSaved,
  onReload,
}: {
  items: ClientSummary[];
  timeZone: string;
  visibility: Record<ClientTableColumn, boolean>;
  sort: string;
  order: "asc" | "desc";
  onSortChange: (sort: string, order: "asc" | "desc") => void;
  selectedIds: Set<string>;
  onToggleSelect: (id: string, checked: boolean) => void;
  onToggleSelectAll: (checked: boolean) => void;
  editingId: string | null;
  onStartEdit: (id: string | null) => void;
  onCancelEdit: () => void;
  onInlineSaved: (client: ClientDetail) => void;
  onReload: () => void;
}) {
  const allSelected = items.length > 0 && items.every((item) => selectedIds.has(item.id));
  const someSelected = items.some((item) => selectedIds.has(item.id));

  const columns = useMemo<ColumnDef<ClientSummary>[]>(() => {
    const sortButton = (columnId: string, label: string) => {
      if (!SORTABLE.has(columnId)) return <span>{label}</span>;
      const active = sort === columnId;
      return (
        <Button variant="unstyled" size="none"
          type="button"
          onClick={() =>
            onSortChange(columnId, active ? (order === "asc" ? "desc" : "asc") : "asc")
          }
          className="inline-flex items-center gap-1 font-medium text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {label}
          <span aria-hidden="true" className="text-[10px]">
            {active ? (order === "asc" ? "▲" : "▼") : "↕"}
          </span>
        </Button>
      );
    };

    return [
      {
        id: "select",
        header: () => (
          <input
            type="checkbox"
            aria-label="Select all clients on this page"
            checked={allSelected}
            ref={(element) => {
              if (element) element.indeterminate = someSelected && !allSelected;
            }}
            onChange={(event) => onToggleSelectAll(event.target.checked)}
            className="h-4 w-4 rounded border-border"
          />
        ),
        cell: ({ row }) => (
          <input
            type="checkbox"
            aria-label={`Select ${row.original.clientCode} ${row.original.brandName}`}
            checked={selectedIds.has(row.original.id)}
            onChange={(event) => onToggleSelect(row.original.id, event.target.checked)}
            className="h-4 w-4 rounded border-border"
          />
        ),
      },
      {
        id: "clientCode",
        header: () => sortButton("clientCode", COLUMN_LABELS.clientCode),
        cell: ({ row }) => (
          <Link
            href={`/clients/${row.original.id}`}
            className="font-mono text-xs text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {row.original.clientCode}
          </Link>
        ),
      },
      {
        id: "brandName",
        header: () => sortButton("brandName", COLUMN_LABELS.brandName),
        cell: ({ row }) => (
          <Link
            href={`/clients/${row.original.id}`}
            className="font-medium text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {row.original.brandName}
          </Link>
        ),
      },
      {
        id: "primaryContact",
        header: () => COLUMN_LABELS.primaryContact,
        cell: ({ row }) => {
          const contact = row.original.primaryContact;
          if (!contact) return <span className="text-muted-foreground">—</span>;
          return (
            <span className="flex flex-col text-xs">
              <span className="text-foreground">{contact.name}</span>
              {contact.phone ? <span className="text-muted-foreground">{contact.phone}</span> : null}
              {contact.email ? (
                <span className="break-all text-muted-foreground">{contact.email}</span>
              ) : null}
            </span>
          );
        },
      },
      {
        id: "services",
        header: () => COLUMN_LABELS.services,
        cell: ({ row }) => (
          <span className="text-xs text-foreground">{servicesSummary(row.original.services)}</span>
        ),
      },
      {
        id: "stage",
        header: () => sortButton("stage", COLUMN_LABELS.stage),
        cell: ({ row }) => (
          <span
            className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${stageBadgeClass(row.original.stage)}`}
          >
            {stageLabel(row.original.stage)}
          </span>
        ),
      },
      {
        id: "priority",
        header: () => sortButton("priority", COLUMN_LABELS.priority),
        cell: ({ row }) => (
          <span
            className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${priorityBadgeClass(row.original.priority)}`}
          >
            {priorityLabel(row.original.priority)}
          </span>
        ),
      },
      {
        id: "owner",
        header: () => COLUMN_LABELS.owner,
        cell: ({ row }) => <span className="text-xs">{row.original.owner.name}</span>,
      },
      {
        id: "nextAction",
        header: () => COLUMN_LABELS.nextAction,
        cell: ({ row }) => (
          <span className="block max-w-[14rem] text-xs break-words">
            {row.original.nextAction ?? <span className="text-muted-foreground">—</span>}
          </span>
        ),
      },
      {
        id: "nextActionAt",
        header: () => sortButton("nextActionAt", COLUMN_LABELS.nextActionAt),
        cell: ({ row }) => (
          <span className="text-xs">
            <FollowUpDate client={row.original} timeZone={timeZone} />
          </span>
        ),
      },
      {
        id: "lastContactedAt",
        header: () => sortButton("lastContactedAt", COLUMN_LABELS.lastContactedAt),
        cell: ({ row }) => (
          <span className="text-xs whitespace-nowrap">
            {formatDateTime(row.original.lastContactedAt, timeZone)}
          </span>
        ),
      },
      {
        id: "estimatedValue",
        header: () => sortButton("estimatedValue", COLUMN_LABELS.estimatedValue),
        cell: ({ row }) => (
          <span className="text-xs whitespace-nowrap">
            {formatCurrency(row.original.estimatedValue, row.original.currency)}
          </span>
        ),
      },
      {
        id: "expectedCloseMonth",
        header: () => COLUMN_LABELS.expectedCloseMonth,
        cell: ({ row }) => (
          <span className="text-xs whitespace-nowrap">
            {row.original.expectedCloseMonth ?? (
              <span className="text-muted-foreground">—</span>
            )}
          </span>
        ),
      },
      {
        id: "doNotContact",
        header: () => COLUMN_LABELS.doNotContact,
        cell: ({ row }) =>
          row.original.doNotContact ? (
            <span className="inline-flex rounded-full border border-destructive/50 bg-destructive/10 px-2 py-0.5 text-[11px] font-semibold text-destructive">
              Do not contact
            </span>
          ) : (
            <span className="text-xs text-muted-foreground">—</span>
          ),
      },
      {
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        cell: ({ row }) => (
          <span className="flex flex-wrap items-center gap-1.5">
            <Button variant="outline" size="none"
              type="button"
              aria-expanded={editingId === row.original.id}
              onClick={() =>
                onStartEdit(editingId === row.original.id ? null : row.original.id)
              }
              className="min-h-8 rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {editingId === row.original.id ? "Close" : "Quick edit"}
            </Button>
            {row.original.doNotContact ? (
              <span className="text-[11px] font-medium text-destructive">Calls blocked</span>
            ) : (
              <Link
                href={`/calls/new?clientId=${encodeURIComponent(row.original.id)}`}
                className="min-h-8 rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Log call
              </Link>
            )}
          </span>
        ),
      },
    ];
  }, [
    allSelected,
    editingId,
    onSortChange,
    onStartEdit,
    onToggleSelect,
    onToggleSelectAll,
    order,
    selectedIds,
    someSelected,
    sort,
    timeZone,
  ]);

  // TanStack Table's headless API is intentionally not memoizable by React Compiler.
  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data: items,
    columns,
    getCoreRowModel: getCoreRowModel(),
    manualPagination: true,
    manualSorting: true,
    state: { columnVisibility: visibility as VisibilityState },
  });

  return (
    <>
      <div className="relative hidden overflow-x-auto rounded-lg border border-border bg-card md:block">
        <table className="w-full min-w-[900px] border-collapse text-left text-sm">
          <caption className="sr-only">
            Clients table. Use column headers to sort and quick edit to update a row.
          </caption>
          <thead className="border-b border-border bg-muted/40">
            {table.getHeaderGroups().map((headerGroup) => (
              <tr key={headerGroup.id}>
                {headerGroup.headers.map((header) => (
                  <th
                    key={header.id}
                    scope="col"
                    aria-sort={
                      SORTABLE.has(header.column.id) && sort === header.column.id
                        ? order === "asc"
                          ? "ascending"
                          : "descending"
                        : undefined
                    }
                    className="px-3 py-2.5 text-xs font-medium whitespace-nowrap text-foreground"
                  >
                    {header.isPlaceholder
                      ? null
                      : flexRender(header.column.columnDef.header, header.getContext())}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody className="divide-y divide-border">
            {table.getRowModel().rows.map((row) => {
              const client = row.original;
              const editing = editingId === client.id;
              return (
                <Fragment key={row.id}>
                  <tr className="align-top">
                    {row.getVisibleCells().map((cell) => (
                      <td key={cell.id} className="px-3 py-2.5 align-top">
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </td>
                    ))}
                  </tr>
                  {editing ? (
                    <tr className="bg-muted/20">
                      <td colSpan={row.getVisibleCells().length} className="px-3 py-3">
                        <ClientInlineEditor
                          client={client}
                          timeZone={timeZone}
                          onSaved={onInlineSaved}
                          onCancel={onCancelEdit}
                          onReload={onReload}
                        />
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      <ul className="space-y-3 md:hidden">
        {items.map((client) => {
          const editing = editingId === client.id;
          const status = followUpStatus(client.nextActionAt, timeZone);
          return (
            <li
              key={client.id}
              className="space-y-3 rounded-lg border border-border bg-card p-4"
            >
              <div className="flex items-start gap-3">
                <input
                  type="checkbox"
                  aria-label={`Select ${client.clientCode} ${client.brandName}`}
                  checked={selectedIds.has(client.id)}
                  onChange={(event) => onToggleSelect(client.id, event.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-border"
                />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <Link
                      href={`/clients/${client.id}`}
                      className="font-semibold break-words text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {client.brandName}
                    </Link>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {client.clientCode}
                    </span>
                  </div>
                  <Badges client={client} />
                  <div className="space-y-1 text-xs text-foreground">
                    {client.primaryContact ? (
                      <p className="break-words">
                        <span className="text-muted-foreground">Contact: </span>
                        {client.primaryContact.name}
                        {client.primaryContact.phone ? ` · ${client.primaryContact.phone}` : ""}
                        {client.primaryContact.email ? ` · ${client.primaryContact.email}` : ""}
                      </p>
                    ) : (
                      <p className="text-muted-foreground">No primary contact</p>
                    )}
                    <p className="break-words">
                      <span className="text-muted-foreground">Needs: </span>
                      {servicesSummary(client.services)}
                    </p>
                    <p className="break-words">
                      <span className="text-muted-foreground">Next: </span>
                      {client.nextAction || "—"}
                    </p>
                    <p>
                      <span className="text-muted-foreground">Due: </span>
                      {client.nextActionAt ? (
                        <span className="inline-flex flex-wrap items-center gap-1.5">
                          <span>{formatDateTime(client.nextActionAt, timeZone)}</span>
                          {status ? (
                            <span className={`text-[11px] ${statusBadgeClass(status)}`}>
                              {followUpStatusLabel(status)}
                            </span>
                          ) : null}
                        </span>
                      ) : (
                        "—"
                      )}
                    </p>
                    <p>
                      <span className="text-muted-foreground">Owner: </span>
                      {client.owner.name}
                    </p>
                    <p>
                      <span className="text-muted-foreground">Last contacted: </span>
                      {formatDateTime(client.lastContactedAt, timeZone)}
                    </p>
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <Link
                  href={`/clients/${client.id}`}
                  className="inline-flex min-h-9 items-center rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  Open
                </Link>
                {client.doNotContact ? (
                  <span className="inline-flex min-h-9 items-center rounded-md border border-destructive/40 bg-destructive/10 px-3 py-1.5 text-xs font-medium text-destructive">
                    Calls blocked — DNC
                  </span>
                ) : (
                  <>
                  {telHref(client.primaryContact?.phone) ? (
                    <a
                      href={telHref(client.primaryContact?.phone)!}
                      className="inline-flex min-h-9 items-center rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      Call
                    </a>
                  ) : null}
                  <Link
                    href={`/calls/new?clientId=${encodeURIComponent(client.id)}`}
                    className="inline-flex min-h-9 items-center rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    Log call
                  </Link>
                  </>
                )}
                <Button variant="outline" size="none"
                  type="button"
                  aria-expanded={editing}
                  onClick={() => onStartEdit(editing ? null : client.id)}
                  className="min-h-9 rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {editing ? "Close quick edit" : "Quick edit"}
                </Button>
              </div>
              {editing ? (
                <ClientInlineEditor
                  client={client}
                  timeZone={timeZone}
                  onSaved={onInlineSaved}
                  onCancel={onCancelEdit}
                  onReload={onReload}
                />
              ) : null}
            </li>
          );
        })}
      </ul>
    </>
  );
}
