"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { API, Empty, Field, Loading, PageHeader, Status, formatWhen, inputClass, send, useAction, useLive, useOptions } from "./ui";

type Activity = {
  items: { id: string; entityType: string; entityId: string; action: string; createdAt: string; actor: { name: string } | null }[];
  total: number; page: number; pageCount: number; entityTypes: string[]; timeZone: string;
};
type Jobs = {
  items: { id: string; type: string; attempts: number; lastError: string | null; updatedAt: string }[];
  pending: number; timeZone: string;
};

const HREFS: Record<string, string> = { Client: "/clients/", CallLog: "/calls/", Project: "/projects/" };
const describe = (action: string) => action.replace(/[._]/g, " ").toLowerCase();

export function SystemActivityClient() {
  const [filters, setFilters] = useState({ entityType: "", actorId: "" });
  const [page, setPage] = useState(1);
  const query = new URLSearchParams({
    page: String(page),
    ...Object.fromEntries(Object.entries(filters).filter(([, value]) => value)),
  }).toString();
  const activity = useLive<Activity>(`${API}/activity?${query}`, 30_000);
  const jobs = useLive<Jobs>(`${API}/jobs`, 30_000);
  const options = useOptions();
  const action = useAction(jobs.refresh);

  function filter(name: keyof typeof filters, value: string) {
    setFilters((current) => ({ ...current, [name]: value }));
    setPage(1);
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Audit history" hint="A read-only record of changes, imports, exports, deletions and restores." />

      <section aria-labelledby="jobs-heading" className="rounded-lg border border-border bg-card p-4">
        <h2 id="jobs-heading" className="text-sm font-semibold">Failed delivery jobs</h2>
        {!jobs.data ? (
          <Loading error={jobs.error} />
        ) : (
          <>
            <p className="text-xs text-muted-foreground">{jobs.data.pending} waiting to be sent.</p>
            {jobs.data.items.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">No failed jobs.</p> : null}
            <ul className="mt-2 space-y-2">
              {jobs.data.items.map((job) => (
                <li key={job.id} className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="flex-1">
                    {job.type} · {job.attempts} attempts · {formatWhen(job.updatedAt, jobs.data!.timeZone)}
                    <span className="block text-xs text-destructive">{job.lastError}</span>
                  </span>
                  <Button variant="outline" size="sm" type="button" disabled={action.busy}
                    onClick={() => void action.run(() => send(`jobs/${job.id}/retry`, "POST", {}), "Queued again.")}>
                    Retry
                  </Button>
                </li>
              ))}
            </ul>
            <Status error={action.error} message={action.message} />
          </>
        )}
      </section>

      <div className="flex flex-wrap items-end gap-3">
        <Field label="Record type">
          <NativeSelect className={inputClass} value={filters.entityType} onChange={(e) => filter("entityType", e.target.value)}>
            <option value="">All records</option>
            {activity.data?.entityTypes.map((type) => <option key={type} value={type}>{type}</option>)}
          </NativeSelect>
        </Field>
        <Field label="Member">
          <NativeSelect className={inputClass} value={filters.actorId} onChange={(e) => filter("actorId", e.target.value)}>
            <option value="">Everyone</option>
            {options?.members.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
          </NativeSelect>
        </Field>
      </div>

      <Status error={activity.error} />
      {!activity.data ? (
        <Loading error={activity.error} />
      ) : activity.data.items.length === 0 ? (
        <Empty>No activity matches these filters.</Empty>
      ) : (
        <>
          <ul className="divide-y divide-border rounded-lg border border-border bg-card">
            {activity.data.items.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm">
                <span className="min-w-0 break-words">
                  <span className="font-medium">{item.actor?.name ?? "System"}</span> · {describe(item.action)} ·{" "}
                  {HREFS[item.entityType] ? (
                    <a className="underline" href={`${HREFS[item.entityType]}${item.entityId}`}>{item.entityType}</a>
                  ) : (
                    item.entityType
                  )}
                </span>
                <span className="text-xs text-muted-foreground">{formatWhen(item.createdAt, activity.data!.timeZone)}</span>
              </li>
            ))}
          </ul>
          <nav aria-label="Audit pages" className="flex items-center gap-3 text-sm">
            <Button variant="outline" size="sm" type="button" disabled={activity.data.page <= 1} onClick={() => setPage((p) => p - 1)}>Newer</Button>
            <span>Page {activity.data.page} of {activity.data.pageCount}</span>
            <Button variant="outline" size="sm" type="button" disabled={activity.data.page >= activity.data.pageCount} onClick={() => setPage((p) => p + 1)}>Older</Button>
          </nav>
        </>
      )}
    </div>
  );
}
