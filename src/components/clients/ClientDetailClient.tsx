"use client";

import { retentionDays } from "@/lib/workspace-general";
import { Button } from "@/components/ui/button";
import { useCallback, useEffect, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import Link from "next/link";
import type { ClientDetail, OwnerSummary } from "@/server/services/clients";
import { CompleteFollowUp } from "@/components/work/CompleteFollowUp";
import { NotesClient } from "@/components/work/NotesClient";
import { CallNotesPanel } from "@/components/calls/CallNotesPanel";
import { ClientFilesPanel } from "@/components/files";
import { ProposalsClient } from "@/components/work/ProposalsClient";
import { ConnectTab } from "@/components/work/ConnectTab";
import { ClientProjectsTab, ClientMeetingsTab, ClientTasksTab } from "@/components/work/ClientWorkTabs";
import {
  clientGet,
  clientSend,
  describeClientApiError,
  isStaleVersionError,
} from "./api";
import {
  followUpStatus,
  followUpStatusLabel,
  formatCurrency,
  formatDateTime,
  normalizeSocialLinks,
  priorityLabel,
  safeHttpUrl,
  servicesSummary,
  stageLabel,
} from "./format";
import { ClientOverviewForm } from "./ClientOverviewForm";
import { ClientContacts } from "./ClientContacts";
import { ClientDncSection } from "./ClientDncSection";
import { ClientActivityTab } from "./ClientActivityTab";

type TabKey = "overview" | "notes" | "call-notes" | "tasks" | "meetings" | "proposals" | "projects" | "connect" | "files" | "activity";

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: "overview", label: "Overview" },
  { key: "call-notes", label: "Call notes" },
  { key: "notes", label: "General notes" },
  { key: "tasks", label: "Tasks" },
  { key: "meetings", label: "Meetings" },
  { key: "proposals", label: "Proposals" },
  { key: "projects", label: "Projects" },
  { key: "connect", label: "Connect" },
  { key: "files", label: "Files" },
  { key: "activity", label: "Activity" },
];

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

export function ClientDetailClient({
  initialClient,
  initialTimeZone,
}: {
  initialClient: ClientDetail;
  initialTimeZone: string;
}) {
  const [client, setClient] = useState(initialClient);
  const [timeZone] = useState(initialTimeZone);
  const [tab, setTab] = useState<TabKey>("overview");
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [members, setMembers] = useState<OwnerSummary[]>([]);
  const [notice, setNotice] = useState("");
  const [moved, setMoved] = useState<{ deletedAt: string } | null>(null);
  const [moveConfirm, setMoveConfirm] = useState(false);
  const [movePending, setMovePending] = useState(false);
  const [moveError, setMoveError] = useState("");
  const [moveStale, setMoveStale] = useState(false);

  const loadDetail = useCallback(async (): Promise<void> => {
    setLoading(true);
    setLoadError("");
    try {
      const res = await clientGet<{ client: ClientDetail }>(
        `/api/clients/${encodeURIComponent(client.id)}`,
      );
      setClient(res.client);
    } catch (error) {
      setLoadError(describeClientApiError(error));
    } finally {
      setLoading(false);
    }
  }, [client.id]);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      void (async () => {
        try {
          const res = await clientGet<{ members: OwnerSummary[] }>("/api/clients/members");
          setMembers(Array.isArray(res.members) ? res.members : []);
        } catch {
          // The current owner remains selectable even if the member list fails to load.
        }
      })();
    }, 0);
    return () => window.clearTimeout(handle);
  }, []);

  function onOverviewSaved(updated: ClientDetail) {
    setClient(updated);
    setNotice("Client details saved.");
    setLoadError("");
  }

  function onDncSaved(updated: ClientDetail) {
    setClient(updated);
    setNotice("Do-not-contact updated and recorded.");
    setLoadError("");
  }

  async function handleMoveToTrash() {
    setMovePending(true);
    setMoveError("");
    setMoveStale(false);
    try {
      const res = await clientSend<{ ok: true; deletedAt: string }>(
        "/api/trash/soft-delete",
        "POST",
        {
          entityType: "Client",
          entityId: client.id,
          expectedVersion: client.version,
        },
      );
      setMoved({ deletedAt: res.deletedAt });
    } catch (error) {
      if (isStaleVersionError(error)) {
        setMoveStale(true);
        setMoveError("This client changed by someone else. Reload the latest data and try again.");
      } else {
        setMoveError(describeClientApiError(error));
      }
    } finally {
      setMovePending(false);
    }
  }

  function handleTabKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex = index;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % TABS.length;
    else if (event.key === "ArrowLeft") nextIndex = (index - 1 + TABS.length) % TABS.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = TABS.length - 1;
    else return;
    event.preventDefault();
    const next = TABS[nextIndex]!;
    setTab(next.key);
    const element = document.getElementById(`client-tab-${next.key}`);
    element?.focus();
  }

  if (moved) {
    return (
      <div className="space-y-4 rounded-lg border border-border bg-card p-6">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">Client moved to Trash</h1>
        <p className="text-sm text-muted-foreground">
          {client.brandName} ({client.clientCode}) was moved to Trash. It can be restored for 30
          days before permanent deletion becomes available.
        </p>
        <div className="flex flex-wrap gap-3">
          <Link
            href="/trash"
            className="inline-flex min-h-9 items-center rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Open Trash to restore
          </Link>
          <Link
            href="/clients"
            className="inline-flex min-h-9 items-center rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Back to clients
          </Link>
        </div>
      </div>
    );
  }

  const status = followUpStatus(client.nextActionAt, timeZone);
  const websiteUrl = safeHttpUrl(client.website);
  const socialLinks = normalizeSocialLinks(client.socialLinks);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/clients"
          className="text-sm font-medium text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          ← Back to clients
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          {loading ? (
            <span role="status" className="text-xs text-muted-foreground">
              Refreshing client…
            </span>
          ) : null}
          {!client.doNotContact ? (
            <Link
              href={`/calls/new?clientId=${encodeURIComponent(client.id)}`}
              className="inline-flex min-h-9 items-center rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Log call
            </Link>
          ) : (
            <span className="inline-flex min-h-9 items-center rounded-md border border-destructive/50 bg-destructive/10 px-3 py-1.5 text-sm font-medium text-destructive">
              Calls blocked — do not contact
            </span>
          )}
        </div>
      </div>

      {client.doNotContact ? (
        <div
          role="alert"
          className="space-y-1 rounded-lg border border-destructive/50 bg-destructive/10 p-4 text-destructive"
        >
          <p className="text-sm font-semibold">Do not contact</p>
          <p className="text-sm">
            Call initiation and outreach actions are blocked for this client. Do not remove this
            flag while editing the lead.
            {client.doNotContactReason ? ` Recorded reason: ${client.doNotContactReason}` : ""}
          </p>
        </div>
      ) : null}

      {loadError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
        >
          <span>{loadError}</span>
          <Button variant="outline" size="none"
            type="button"
            onClick={() => void loadDetail()}
            className="rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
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

      <header className="space-y-4 rounded-lg border border-border bg-card p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1.5">
            <p className="font-mono text-xs text-muted-foreground">{client.clientCode}</p>
            <h1 className="text-2xl font-semibold tracking-tight break-words text-foreground">
              {client.brandName}
            </h1>
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${stageBadgeClass(client.stage)}`}
              >
                {stageLabel(client.stage)}
              </span>
              <span
                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${priorityBadgeClass(client.priority)}`}
              >
                {priorityLabel(client.priority)}
              </span>
              {client.needsTeamInput ? (
                <span className="inline-flex items-center rounded-full border border-accent/40 bg-accent-soft px-2 py-0.5 text-xs font-medium text-foreground">
                  Needs team input
                </span>
              ) : null}
              {client.doNotContact ? (
                <span className="inline-flex items-center rounded-full border border-destructive/50 bg-destructive/10 px-2 py-0.5 text-xs font-semibold text-destructive">
                  Do not contact
                </span>
              ) : null}
            </div>
          </div>
          <dl className="grid w-full grid-cols-1 gap-x-6 gap-y-2 text-sm sm:w-auto sm:grid-cols-2">
            <div>
              <dt className="text-xs text-muted-foreground">Owner</dt>
              <dd className="font-medium text-foreground">{client.owner.name}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Next action</dt>
              <dd className="break-words text-foreground space-y-1"><span className="block">{client.nextAction ?? "—"}</span>
              {client.nextActionAt && client.nextAction && !["WON", "LOST"].includes(client.stage) && <CompleteFollowUp clientId={client.id} version={client.version} timeZone={timeZone} onDone={() => void loadDetail()} />}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Next action date</dt>
              <dd className="text-foreground">
                {client.nextActionAt ? (
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    <span>{formatDateTime(client.nextActionAt, timeZone)}</span>
                    {status ? (
                      <span
                        className={`text-xs font-medium ${
                          status === "overdue"
                            ? "text-destructive"
                            : status === "today"
                              ? "text-amber-700 dark:text-amber-300"
                              : "text-muted-foreground"
                        }`}
                      >
                        {followUpStatusLabel(status)}
                      </span>
                    ) : null}
                  </span>
                ) : (
                  "—"
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Requirements</dt>
              <dd className="break-words text-foreground">{servicesSummary(client.services)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Last contacted</dt>
              <dd className="text-foreground">{formatDateTime(client.lastContactedAt, timeZone)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Estimated value</dt>
              <dd className="text-foreground">
                {formatCurrency(client.estimatedValue, client.currency)}
              </dd>
            </div>
          </dl>
        </div>
      </header>

      <div
        role="tablist"
        aria-label="Client sections"
        className="flex flex-wrap gap-1 border-b border-border"
      >
        {TABS.map((entry, index) => {
          const selected = tab === entry.key;
          return (
            <Button variant="unstyled" size="none"
              key={entry.key}
              id={`client-tab-${entry.key}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`client-panel-${entry.key}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => setTab(entry.key)}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
              className={`min-h-10 shrink-0 border-b-2 px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                selected
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              {entry.label}
            </Button>
          );
        })}
      </div>

      <div
        id={`client-panel-${tab}`}
        role="tabpanel"
        aria-labelledby={`client-tab-${tab}`}
        className="space-y-5"
      >
        {tab === "overview" ? (
          <>
            <section
              aria-labelledby="overview-snapshot-heading"
              className="space-y-3 rounded-lg border border-border bg-card p-4 sm:p-5"
            >
              <h2
                id="overview-snapshot-heading"
                className="text-lg font-semibold tracking-tight text-foreground"
              >
                Snapshot
              </h2>
              <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-xs text-muted-foreground">Website</dt>
                  <dd className="break-all text-foreground">
                    {websiteUrl ? (
                      <a
                        href={websiteUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {client.website}
                      </a>
                    ) : client.website ? (
                      client.website
                    ) : (
                      "—"
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Industry · City · Source</dt>
                  <dd className="break-words text-foreground">
                    {[client.industry, client.city, client.source].filter(Boolean).join(" · ") || "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Estimated value</dt>
                  <dd className="text-foreground">
                    {formatCurrency(client.estimatedValue, client.currency)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Expected close month</dt>
                  <dd className="text-foreground">{client.expectedCloseMonth ?? "—"}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Lost reason</dt>
                  <dd className="break-words text-foreground">
                    {client.stage === "LOST"
                      ? [
                          client.lostReason,
                          client.lostReasonDetail ? `(${client.lostReasonDetail})` : null,
                        ]
                          .filter(Boolean)
                          .join(" ") || "—"
                      : "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Created</dt>
                  <dd className="text-foreground">{formatDateTime(client.createdAt, timeZone)}</dd>
                </div>
                {client.externalLeadId && <div><dt className="text-xs text-muted-foreground">External lead ID</dt><dd>{client.externalLeadId}</dd></div>}
                {client.importedDetails !== null && typeof client.importedDetails === "object" && <div className="sm:col-span-2">
                  <dt className="text-xs text-muted-foreground">Imported lead details</dt>
                  <dd className="space-y-2">{Object.entries(client.importedDetails).map(([label, value]) => <div key={label} className="break-words whitespace-pre-wrap"><span className="font-medium">{label}</span><br />{String(value)}</div>)}</dd>
                </div>}
                <div className="sm:col-span-2">
                  <dt className="text-xs text-muted-foreground">Social links</dt>
                  <dd className="space-y-1 text-foreground">
                    {socialLinks.length === 0 ? (
                      "—"
                    ) : (
                      <ul className="space-y-1">
                        {socialLinks.map((link, index) => (
                          <li key={`${link.url}-${index}`} className="break-all">
                            <a
                              href={link.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                              {link.label}
                            </a>
                          </li>
                        ))}
                      </ul>
                    )}
                  </dd>
                </div>
              </dl>
            </section>

            <ClientOverviewForm
              key={`overview-${client.version}`}
              client={client}
              members={members}
              timeZone={timeZone}
              onSaved={onOverviewSaved}
              onReload={() => {
                setNotice("");
                void loadDetail();
              }}
            />

            <ClientContacts client={client} onRefresh={loadDetail} onReload={() => void loadDetail()} />

            <ClientDncSection
              key={`dnc-${client.version}`}
              client={client}
              onSaved={onDncSaved}
              onReload={() => void loadDetail()}
            />

            <section
              aria-labelledby="trash-heading"
              className="space-y-3 rounded-lg border border-border bg-card p-4 sm:p-5"
            >
              <h2 id="trash-heading" className="text-lg font-semibold tracking-tight text-foreground">
                Move to Trash
              </h2>
              <p className="text-sm text-muted-foreground">
                Moving this client to Trash hides it from lists and can be undone from the Trash
                page for {retentionDays()} days.
              </p>
              {moveError ? (
                <div
                  role="alert"
                  className="space-y-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
                >
                  <p>{moveError}</p>
                  {moveStale ? (
                    <Button variant="outline" size="none"
                      type="button"
                      onClick={() => {
                        setMoveError("");
                        setMoveStale(false);
                        setMoveConfirm(false);
                        void loadDetail();
                      }}
                      className="min-h-9 rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted"
                    >
                      Reload latest
                    </Button>
                  ) : null}
                </div>
              ) : null}
              {moveConfirm ? (
                <div className="space-y-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm">
                  <p>
                    Move {client.brandName} ({client.clientCode}) to Trash? It can be restored for 30
                    days.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="unstyled" size="none"
                      type="button"
                      disabled={movePending}
                      onClick={() => void handleMoveToTrash()}
                      className="min-h-9 rounded-md bg-destructive px-3 py-1.5 text-sm font-medium text-white disabled:opacity-60"
                    >
                      {movePending ? "Moving…" : "Confirm move to Trash"}
                    </Button>
                    <Button variant="outline" size="none"
                      type="button"
                      disabled={movePending}
                      onClick={() => setMoveConfirm(false)}
                      className="min-h-9 rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted disabled:opacity-60"
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              ) : (
                <Button variant="outline" size="none"
                  type="button"
                  onClick={() => {
                    setMoveConfirm(true);
                    setMoveError("");
                  }}
                  className="min-h-9 rounded-md border border-destructive/50 bg-background px-3 py-1.5 text-sm font-medium text-destructive hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  Move to Trash
                </Button>
              )}
            </section>
          </>
        ) : null}

        {tab === "call-notes" ? (
          <CallNotesPanel clientId={client.id} doNotContact={client.doNotContact} />
        ) : null}
        {tab === "notes" ? <NotesClient clientId={client.id} /> : null}
        {tab === "tasks" ? <ClientTasksTab clientId={client.id} /> : null}
        {tab === "meetings" ? <ClientMeetingsTab clientId={client.id} /> : null}
        {tab === "projects" ? <ClientProjectsTab clientId={client.id} /> : null}
        {tab === "connect" ? <ConnectTab clientId={client.id} key={String(client.doNotContact)} /> : null}
        {tab === "proposals" ? <ProposalsClient clientId={client.id} /> : null}
        {tab === "files" ? <ClientFilesPanel clientId={client.id} /> : null}
        {tab === "activity" ? <ClientActivityTab client={client} timeZone={timeZone} /> : null}
      </div>
    </div>
  );
}
