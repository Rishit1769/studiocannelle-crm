"use client";

import { retentionDays } from "@/lib/workspace-general";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useRouter } from "next/navigation";
import { useState } from "react";
import FullCalendar from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/daygrid";
import timeGridPlugin from "@fullcalendar/timegrid";
import listPlugin from "@fullcalendar/list";
import interactionPlugin from "@fullcalendar/interaction";
import luxonPlugin from "@fullcalendar/luxon3";
import type { EventDropArg } from "@fullcalendar/core";
import type { EventResizeDoneArg } from "@fullcalendar/interaction";
import { DateTime } from "luxon";
import { ClientApiError, describeClientApiError } from "@/components/clients/api";
import {
  API, Empty, Field, Loading, Modal, PageHeader, Status, buttonClass, formatWhen, fromLocalInput, humanize, inputClass,
  primaryClass, send, toLocalInput, useAction, useLive, useOptions, type Options,
} from "./ui";

type Item = {
  key: string; kind: "event" | "task" | "followup" | "project" | "milestone"; id: string; type: string; title: string;
  startsAt: string; endsAt: string | null; version: number; clientId: string | null; clientName: string | null; href: string;
};
type Feed = { items: Item[]; timeZone: string };
type EventDetail = {
  id: string; type: string; title: string; startsAt: string; endsAt: string; clientId: string | null; version: number;
  location: string | null; link: string | null; notes: string | null; agenda: string | null; attendees: { userId: string }[];
};
export type Prefill = { clientId?: string; callLogId?: string; title?: string; startsAt?: string };

const COLORS: Record<string, string> = { MEETING: "#2563eb", FOLLOW_UP: "#b45309", DEADLINE: "#b91c1c", INTERNAL: "#4b5563" };
const TYPES = ["MEETING", "FOLLOW_UP", "DEADLINE", "INTERNAL"];

/** Retries with confirmation when the server reports an attendee clash. */
async function withConflictConfirm(request: (confirm: boolean) => Promise<unknown>) {
  try {
    await request(false);
  } catch (error) {
    if (!(error instanceof ClientApiError) || error.code !== "SCHEDULE_CONFLICT") throw error;
    const conflicts = (error.payload as { conflicts?: { title: string }[] }).conflicts ?? [];
    if (!window.confirm(`Schedule conflict with: ${conflicts.map((c) => c.title).join(", ")}. Save anyway?`)) {
      throw new Error("Not saved because of the schedule conflict.");
    }
    await request(true);
  }
}

export function CalendarClient({ prefill, initialEventId }: { prefill: Prefill | null; initialEventId: string }) {
  const router = useRouter();
  const options = useOptions();
  const [range, setRange] = useState<{ from: string; to: string } | null>(null);
  const [filters, setFilters] = useState({ memberId: "", clientId: "", type: "" });
  const [tab, setTab] = useState<"calendar" | "timeline">("calendar");
  const [showYear, setShowYear] = useState(false);
  const [editing, setEditing] = useState<string>(initialEventId);
  const [creating, setCreating] = useState<Prefill | null>(prefill);
  const [error, setError] = useState<string | null>(null);
  const [now] = useState(() => DateTime.utc());

  const span =
    tab === "timeline" ? { from: now.minus({ days: 14 }).toISO(), to: now.plus({ days: 180 }).toISO() } : range;
  const query = new URLSearchParams({
    ...(span ?? { from: now.minus({ days: 45 }).toISO(), to: now.plus({ days: 45 }).toISO() }),
    ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v)),
  }).toString();
  const feed = useLive<Feed>(`${API}/calendar?${query}`, 15_000);
  const zone = feed.data?.timeZone ?? "Asia/Kolkata";
  const items = feed.data?.items ?? [];

  async function drop(info: EventDropArg | EventResizeDoneArg) {
    const item = info.event.extendedProps.item as Item;
    setError(null);
    try {
      await withConflictConfirm((confirmConflicts) =>
        send("calendar/reschedule", "POST", {
          kind: item.kind,
          id: item.id,
          expectedVersion: item.version,
          startsAt: info.event.start!.toISOString(),
          endsAt: item.kind === "event" ? (info.event.end?.toISOString() ?? null) : null,
          confirmConflicts,
        }),
      );
      feed.refresh();
    } catch (caught) {
      info.revert();
      setError(describeClientApiError(caught));
    }
  }

  function openItem(item: Item) {
    if (item.kind === "event") setEditing(item.id);
    else router.push(item.href);
  }

  return (
    <div className="space-y-4">
      <PageHeader title="Calendar" hint={`Meetings, follow-ups and deadlines in ${zone}.`}>
        <div role="group" aria-label="View" className="flex flex-wrap gap-1">
          {(["calendar", "timeline"] as const).map((value) => (
            <Button variant="unstyled" size="none" key={value} type="button" aria-pressed={tab === value && !showYear} onClick={() => { setTab(value); setShowYear(false); }} className={tab === value && !showYear ? primaryClass : buttonClass}>
              {humanize(value.toUpperCase())}
            </Button>
          ))}
          <Button variant="unstyled" size="none" type="button" aria-pressed={showYear} onClick={() => setShowYear(true)} className={showYear ? primaryClass : buttonClass}>Year</Button>
        </div>
        <Button size="sm" type="button" onClick={() => setCreating({})}>New event</Button>
      </PageHeader>
      <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground" aria-label="Event type colours">
        {([["MEETING", "Meeting", "bg-blue-600"], ["FOLLOW_UP", "Follow-up", "bg-amber-700"], ["DEADLINE", "Deadline", "bg-red-700"], ["INTERNAL", "Internal", "bg-gray-600"]] as const).map(([type, label, color]) => (
          <span key={type} className="inline-flex items-center gap-1.5"><span className={`h-2.5 w-2.5 rounded-full ${color}`} aria-hidden="true" />{label}</span>
        ))}
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Calendar filters">
        <NativeSelect aria-label="Member" className={`${inputClass} !w-auto`} value={filters.memberId} onChange={(e) => setFilters((f) => ({ ...f, memberId: e.target.value }))}>
          <option value="">All members</option>
          {options?.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </NativeSelect>
        <NativeSelect aria-label="Client" className={`${inputClass} !w-auto`} value={filters.clientId} onChange={(e) => setFilters((f) => ({ ...f, clientId: e.target.value }))}>
          <option value="">All clients</option>
          {options?.clients.map((c) => <option key={c.id} value={c.id}>{c.brandName}</option>)}
        </NativeSelect>
        <NativeSelect aria-label="Type" className={`${inputClass} !w-auto`} value={filters.type} onChange={(e) => setFilters((f) => ({ ...f, type: e.target.value }))}>
          <option value="">All types</option>
          {TYPES.map((t) => <option key={t} value={t}>{humanize(t)}</option>)}
        </NativeSelect>
      </div>
      <Status error={error ?? feed.error} />

      {showYear ? (
        <YearView items={items} zone={zone} onOpen={openItem} />
      ) : tab === "calendar" ? (
        <div className="overflow-x-auto rounded-xl border border-border bg-card p-3 text-sm shadow-xs">
          <FullCalendar
            key={zone}
            plugins={[dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin, luxonPlugin]}
            timeZone={zone}
            initialView={typeof window !== "undefined" && window.innerWidth < 640 ? "listWeek" : "dayGridMonth"}
            headerToolbar={{ left: "prev,next today", center: "title", right: "dayGridMonth,timeGridWeek,timeGridDay,listWeek" }}
            // Text arrows: the icon font has no accessible name.
            buttonIcons={false}
            buttonText={{ prev: "‹", next: "›", listWeek: "agenda" }}
            firstDay={1}
            height="auto"
            editable
            selectable
            eventInteractive
            datesSet={(info) => {
              const next = { from: info.start.toISOString(), to: info.end.toISOString() };
              setRange((current) => (current?.from === next.from && current.to === next.to ? current : next));
            }}
            events={items.map((item) => ({
              id: item.key,
              title: item.clientName && item.kind === "event" ? `${item.title} — ${item.clientName}` : item.title,
              start: item.startsAt,
              end: item.endsAt ?? undefined,
              color: COLORS[item.type],
              durationEditable: item.kind === "event",
              extendedProps: { item },
            }))}
            eventClick={(info) => openItem(info.event.extendedProps.item as Item)}
            dateClick={(info) =>
              setCreating({ startsAt: info.allDay ? DateTime.fromISO(info.dateStr, { zone }).set({ hour: 10 }).toUTC().toISO()! : info.date.toISOString() })
            }
            eventDrop={drop}
            eventResize={drop}
          />
        </div>
      ) : (
        <Timeline items={items} zone={zone} from={now.minus({ days: 14 })} to={now.plus({ days: 180 })} onOpen={openItem} />
      )}
      {!feed.data ? <Loading error={feed.error} /> : null}

      {creating && options ? (
        <Modal title="New event" onClose={() => setCreating(null)}>
          <EventForm options={options} zone={zone} prefill={creating} onSaved={() => { setCreating(null); feed.refresh(); }} />
        </Modal>
      ) : null}
      {editing && options ? (
        <EditEvent id={editing} options={options} zone={zone} onClose={() => setEditing("")} onChange={feed.refresh} />
      ) : null}
    </div>
  );
}

function YearView({ items, zone, onOpen }: { items: Item[]; zone: string; onOpen: (item: Item) => void }) {
  const [year, setYear] = useState(() => DateTime.now().setZone(zone).year);
  const months = Array.from({ length: 12 }, (_, index) => index + 1);
  const monthName = (month: number) => DateTime.fromObject({ year, month, day: 1 }, { zone }).toFormat("LLLL");
  const byMonth = new Map<number, Item[]>();
  for (const item of items) {
    const date = DateTime.fromISO(item.startsAt, { zone });
    if (date.year !== year) continue;
    const list = byMonth.get(date.month) ?? [];
    list.push(item);
    byMonth.set(date.month, list);
  }
  for (const list of byMonth.values()) list.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  return (
    <section aria-label={`Year view ${year}`} className="space-y-3 rounded-xl border border-border bg-card p-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{year}</h2>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" type="button" onClick={() => setYear((value) => value - 1)}>Previous year</Button>
          <Button variant="outline" size="sm" type="button" onClick={() => setYear((value) => value + 1)}>Next year</Button>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {months.map((month) => {
          const rows = byMonth.get(month) ?? [];
          return (
            <article key={month} className="rounded-lg border border-border bg-background p-3">
              <h3 className="text-sm font-semibold">{monthName(month)} <span className="font-normal text-muted-foreground">({rows.length})</span></h3>
              {rows.length === 0 ? (
                <p className="mt-2 text-xs text-muted-foreground">No items</p>
              ) : (
                <ul className="mt-2 space-y-1.5">
                  {rows.slice(0, 8).map((row) => (
                    <li key={row.key} className="flex items-start gap-2 text-xs">
                      <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${COLORS[row.type] ? "" : ""}`} style={{ backgroundColor: COLORS[row.type] ?? "#4b5563" }} aria-hidden="true" />
                      <Button variant="unstyled" size="none" type="button" className="min-w-0 flex-1 text-left underline-offset-2 hover:underline" onClick={() => onOpen(row)}>
                        {row.title}
                      </Button>
                      <span className="shrink-0 text-muted-foreground">{DateTime.fromISO(row.startsAt, { zone }).toFormat("d MMM")}</span>
                    </li>
                  ))}
                  {rows.length > 8 ? <li className="text-xs text-muted-foreground">+{rows.length - 8} more</li> : null}
                </ul>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}

/** Client deadlines and milestones, one row per client. */
function Timeline({ items, zone, from, to, onOpen }: { items: Item[]; zone: string; from: DateTime; to: DateTime; onOpen: (item: Item) => void }) {
  if (!items.length) return <Empty>No meetings, follow-ups or deadlines in the next six months.</Empty>;
  const total = to.toMillis() - from.toMillis();
  const position = (iso: string) => Math.min(98, Math.max(0, ((Date.parse(iso) - from.toMillis()) / total) * 100));
  const groups = Map.groupBy(items, (item) => item.clientName ?? "Internal");
  return (
    <ul className="space-y-3" aria-label="Deadline timeline">
      {[...groups].map(([client, rows]) => (
        <li key={client} className="rounded-lg border border-border bg-card p-3">
          <h2 className="text-sm font-semibold">{client}</h2>
          <div aria-hidden="true" className="relative my-2 h-3 rounded bg-muted">
            <span className="absolute top-0 h-3 w-px bg-foreground" style={{ left: `${position(new Date().toISOString())}%` }} />
            {rows.map((row) => (
              <span key={row.key} title={row.title} className="absolute top-0.5 h-2 w-2 rounded-full bg-destructive" style={{ left: `${position(row.startsAt)}%` }} />
            ))}
          </div>
          <ul className="space-y-1 text-sm">
            {rows.map((row) => (
              <li key={row.key}>
                <Button variant="unstyled" size="none" type="button" className="underline" onClick={() => onOpen(row)}>{row.title}</Button>{" "}
                <span className="text-xs text-muted-foreground">
                  {formatWhen(row.startsAt, zone)}{Date.parse(row.startsAt) < Date.now() && !row.title.startsWith("Done") ? " · past due" : ""}
                </span>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

function EditEvent({ id, options, zone, onClose, onChange }: { id: string; options: Options; zone: string; onClose: () => void; onChange: () => void }) {
  const detail = useLive<EventDetail>(`${API}/events/${encodeURIComponent(id)}`);
  const action = useAction(onChange);
  const event = detail.data;
  return (
    <Modal title="Event" onClose={onClose}>
      {!event ? (
        <Loading error={detail.error} />
      ) : (
        <>
          <EventForm event={event} options={options} zone={zone} onSaved={() => { onChange(); onClose(); }} />
          {event.link ? <a className="text-sm underline" href={event.link} target="_blank" rel="noreferrer noopener">Open meeting link</a> : null}
          <Button variant="unstyled" size="none"
            type="button"
            className="block text-sm text-destructive underline"
            onClick={() => {
              if (!window.confirm(`Cancel this event? It moves to Trash for ${retentionDays()} days.`)) return;
              void action
                .run(() => send("trash/delete", "POST", { entityType: "Event", id: event.id, expectedVersion: event.version }))
                .then((ok) => ok && onClose());
            }}
          >
            Cancel event
          </Button>
          <Status error={action.error} />
        </>
      )}
    </Modal>
  );
}

function EventForm({ event, prefill, options, zone, onSaved }: { event?: EventDetail; prefill?: Prefill; options: Options; zone: string; onSaved: () => void }) {
  const action = useAction(onSaved);
  const [version] = useState(event?.version);
  // A time is never invented: it comes from the event or the slot the user picked.
  const [start, setStart] = useState(toLocalInput(event?.startsAt ?? prefill?.startsAt, zone));
  const [end, setEnd] = useState(toLocalInput(event?.endsAt ?? (prefill?.startsAt ? new Date(Date.parse(prefill.startsAt) + 3_600_000).toISOString() : null), zone));
  return (
    <form
      className="grid gap-3 sm:grid-cols-2"
      onSubmit={(submit) => {
        submit.preventDefault();
        const form = new FormData(submit.currentTarget);
        const value = (name: string) => String(form.get(name) ?? "").trim();
        const body = {
          type: value("type"),
          title: value("title"),
          startsAt: fromLocalInput(start, zone),
          endsAt: fromLocalInput(end, zone),
          clientId: value("clientId") || null,
          location: value("location") || null,
          link: value("link") || null,
          notes: value("notes") || null,
          agenda: value("agenda") || null,
          attendeeIds: form.getAll("attendees").map(String),
        };
        void action.run(() =>
          withConflictConfirm((confirmConflicts) =>
            event
              ? send(`events/${event.id}`, "PATCH", { ...body, confirmConflicts, expectedVersion: version })
              : send("events", "POST", { ...body, confirmConflicts, ...(prefill?.callLogId ? { callLogId: prefill.callLogId } : {}) }),
          ),
        );
      }}
    >
      <div className="sm:col-span-2"><Field label="Title"><Input name="title" required maxLength={200} defaultValue={event?.title ?? prefill?.title} className={inputClass} /></Field></div>
      <Field label="Type">
        <NativeSelect name="type" defaultValue={event?.type ?? "MEETING"} className={inputClass}>
          {TYPES.map((t) => <option key={t} value={t}>{humanize(t)}</option>)}
        </NativeSelect>
      </Field>
      <Field label="Client (optional)">
        <NativeSelect name="clientId" defaultValue={event?.clientId ?? prefill?.clientId ?? ""} className={inputClass}>
          <option value="">None</option>
          {options.clients.map((c) => <option key={c.id} value={c.id}>{c.brandName}</option>)}
        </NativeSelect>
      </Field>
      <Field label="Starts"><Input type="datetime-local" required value={start} onChange={(e) => setStart(e.target.value)} className={inputClass} /></Field>
      <Field label="Ends"><Input type="datetime-local" required value={end} onChange={(e) => setEnd(e.target.value)} className={inputClass} /></Field>
      <Field label="Location"><Input name="location" defaultValue={event?.location ?? ""} className={inputClass} /></Field>
      <Field label="Meeting URL"><Input name="link" type="url" defaultValue={event?.link ?? ""} className={inputClass} /></Field>
      <fieldset className="flex flex-wrap gap-3 text-sm sm:col-span-2">
        <legend className="text-xs font-medium text-muted-foreground">Attendees</legend>
        {options.members.map((m) => (
          <label key={m.id} className="flex items-center gap-1.5">
            <input type="checkbox" name="attendees" value={m.id} defaultChecked={event?.attendees.some((a) => a.userId === m.id)} />
            {m.name}
          </label>
        ))}
      </fieldset>
      <div className="sm:col-span-2"><Field label="Agenda"><Textarea name="agenda" defaultValue={event?.agenda ?? ""} rows={2} className={inputClass} /></Field></div>
      <div className="sm:col-span-2"><Field label="Notes"><Textarea name="notes" defaultValue={event?.notes ?? ""} rows={2} className={inputClass} /></Field></div>
      <div className="flex items-center gap-3 sm:col-span-2">
        <Button size="sm" disabled={action.busy}>{event ? "Save event" : "Create event"}</Button>
        <Status error={action.error} />
      </div>
    </form>
  );
}
