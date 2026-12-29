"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { stageName } from "@/lib/workspace-general";
import {
  API, Empty, Field, Loading, Modal, PageHeader, Status, primaryClass, buttonClass,
  formatWhen, fromLocalInput, humanize, inputClass, send, toLocalInput, useAction, useLive,
} from "./ui";

type FollowUp = {
  id: string; clientCode: string; brandName: string; stage: string; priority: string;
  nextAction: string | null; nextActionAt: string | null; version: number; doNotContact: boolean;
  owner: { id: string; name: string };
};
type Board = { view: string; items: FollowUp[]; total: number; timeZone: string };
type Completion = { id: string; action: string; dueAt: string; completedAt: string; client: { id: string; brandName: string }; actor: { name: string } | null };

const VIEWS = [["pending", "Pending"], ["today", "Today"], ["overdue", "Overdue"], ["upcoming", "Upcoming"]] as const;

export function FollowUpsClient({ ownerId }: { ownerId?: string }) {
  const [view, setView] = useState<(typeof VIEWS)[number][0]>("pending");
  const [page, setPage] = useState(1);
  const [setting, setSetting] = useState<FollowUp | null>(null);
  const [markHot, setMarkHot] = useState(true);
  const [nextAction, setNextAction] = useState("");
  const [nextDate, setNextDate] = useState("");
  const boardQuery = new URLSearchParams({ view, ...(ownerId ? { ownerId } : {}) });
  const board = useLive<Board>(`${API}/followups?${boardQuery}`);
  const completed = useLive<{ items: Completion[]; total: number; timeZone: string }>(
    `${API}/followups/completed?${new URLSearchParams({ page: String(page), ...(ownerId ? { ownerId } : {}) })}`,
  );
  const action = useAction(board.refresh);
  const zone = board.data?.timeZone ?? "Asia/Kolkata";

  function openSchedule(item: FollowUp) {
    setSetting(item);
    setMarkHot(item.priority !== "HOT");
    setNextAction(item.nextAction ?? "");
    const base = item.nextActionAt
      ? new Date(new Date(item.nextActionAt).getTime() + 86_400_000)
      : new Date(Date.now() + 86_400_000);
    setNextDate(toLocalInput(base.toISOString(), zone));
  }

  async function saveSchedule(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!setting) return;
    const saved = await action.run(
      () => send(`followups/${setting.id}`, "PATCH", {
        expectedVersion: setting.version,
        nextAction,
        nextActionAt: fromLocalInput(nextDate, zone),
        ...(markHot ? { priority: "HOT" } : {}),
      }),
      "Follow-up saved.",
    );
    if (saved) setSetting(null);
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Follow-ups" hint={`Due actions and recorded completions. Times shown in ${zone}.`}>
        <Link href="/calendar" className={buttonClass}>Calendar</Link>
      </PageHeader>

      <nav aria-label="Follow-up views" className="flex flex-wrap gap-2">
        {VIEWS.map(([value, label]) => (
          <Button
            key={value}
            type="button"
            variant="unstyled"
            size="none"
            aria-pressed={view === value}
            className={view === value ? primaryClass : buttonClass}
            onClick={() => setView(value)}
          >
            {label}
          </Button>
        ))}
      </nav>

      <Status error={action.error ?? board.error} message={action.message} />
      <section aria-label="Open follow-ups" className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">{VIEWS.find(([v]) => v === view)?.[1]} follow-ups</h2>
          <span className="text-sm text-muted-foreground">{board.data?.total ?? 0} leads</span>
        </div>
        {!board.data ? (
          <Loading error={board.error} />
        ) : board.data.items.length === 0 ? (
          <Empty>No {view} follow-ups.</Empty>
        ) : (
          <ul className="space-y-2">
            {board.data.items.map((item) => (
              <li key={item.id} className="rounded-lg border border-border bg-card p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link href={`/clients/${item.id}`} className="font-medium text-accent underline">{item.brandName}</Link>
                      <span className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">{item.clientCode}</span>
                      <span className="rounded-full border border-border px-2 py-0.5 text-xs">{stageName(item.stage)}</span>
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${item.priority === "HOT" ? "bg-orange-500/15 text-orange-900 dark:text-orange-200" : item.priority === "WARM" ? "bg-amber-500/15 text-amber-900 dark:text-amber-200" : "bg-muted text-muted-foreground"}`}>
                        {humanize(item.priority)}
                      </span>
                      {item.doNotContact ? <span className="text-xs font-medium text-destructive">Do not contact</span> : null}
                    </div>
                    <p className="break-words text-sm whitespace-pre-wrap">{item.nextAction ?? "No next action recorded"}</p>
                    <p className="text-xs text-muted-foreground">
                      Owner {item.owner.name} · Follow up {formatWhen(item.nextActionAt, zone)}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {item.priority !== "HOT" ? (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={action.busy}
                        onClick={() => void action.run(
                          () => send(`followups/${item.id}`, "PATCH", { expectedVersion: item.version, priority: "HOT" }),
                          "Marked Hot.",
                        )}
                      >
                        Mark Hot
                      </Button>
                    ) : null}
                    <Button size="sm" type="button" onClick={() => openSchedule(item)}>Set follow-up</Button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Completed follow-ups" className="space-y-3">
        <h2 className="text-lg font-semibold">Completed follow-ups</h2>
        {!completed.data ? (
          <Loading error={completed.error} />
        ) : completed.data.items.length === 0 ? (
          <Empty>No completed follow-ups yet.</Empty>
        ) : (
          <ul className="space-y-2">
            {completed.data.items.map((item) => (
              <li key={item.id} className="space-y-1 rounded-lg border border-border bg-card p-4">
                <Link href={`/clients/${item.client.id}`} className="font-medium text-accent underline">{item.client.brandName}</Link>
                <p className="break-words text-sm whitespace-pre-wrap">{item.action}</p>
                <p className="text-xs text-muted-foreground">
                  Due {formatWhen(item.dueAt, zone)} · Completed {formatWhen(item.completedAt, zone)} by {item.actor?.name ?? "Former member"}
                </p>
              </li>
            ))}
          </ul>
        )}
        <div className="flex items-center gap-3">
          <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
          <span className="text-sm">Page {page}</span>
          <Button variant="outline" size="sm" disabled={!completed.data || page * 50 >= completed.data.total} onClick={() => setPage(page + 1)}>Next</Button>
        </div>
      </section>

      {setting ? (
        <Modal title={`Set follow-up for ${setting.brandName}`} onClose={() => setSetting(null)}>
          <form className="space-y-3" onSubmit={saveSchedule}>
            <Field label="Next action">
              <Input required maxLength={2000} value={nextAction} onChange={(e) => setNextAction(e.target.value)} className={inputClass} />
            </Field>
            <Field label={`Follow-up date (${zone})`}>
              <Input required type="datetime-local" value={nextDate} onChange={(e) => setNextDate(e.target.value)} className={inputClass} />
            </Field>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={markHot} onChange={(e) => setMarkHot(e.target.checked)} />
              Mark this lead Hot
            </label>
            <Status error={action.error} />
            <Button type="submit" disabled={action.busy}>Save follow-up</Button>
          </form>
        </Modal>
      ) : null}
    </div>
  );
}
