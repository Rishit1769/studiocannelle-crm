"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { API, Field, Loading, Status, send, useAction, useLive } from "./ui";

const hours = (minutes: number) => `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
const day = (value: string) => value.slice(0, 10);

type Time = {
  items: { id: string; workDate: string; minutes: number; note: string; user: { name: string } }[];
  byMember: { name: string; minutes: number }[];
  totalMinutes: number;
};

export function TimeLog({ projectId }: { projectId: string }) {
  const { data, error, refresh } = useLive<Time>(`${API}/projects/${projectId}/time`);
  const action = useAction(refresh);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const element = event.currentTarget;
    const form = new FormData(element);
    void action
      .run(() => send(`projects/${projectId}/time`, "POST", {
        workDate: form.get("workDate"),
        minutes: Math.round(Number(form.get("hours")) * 60),
        note: form.get("note"),
      }), "Time logged.")
      .then((ok) => ok && element.reset());
  };
  return (
    <section aria-label="Time" className="space-y-2">
      <h2 className="text-sm font-semibold">Time</h2>
      {!data ? <Loading error={error} /> : (
        <>
          <p className="text-sm text-muted-foreground">
            {hours(data.totalMinutes)} in total
            {data.byMember.map((m) => ` · ${m.name} ${hours(m.minutes)}`).join("")}
          </p>
          <ul className="space-y-1">
            {data.items.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="flex-1">{day(entry.workDate)} · {entry.user.name} · {hours(entry.minutes)}{entry.note ? ` · ${entry.note}` : ""}</span>
                <Button variant="unstyled" size="none" type="button" className="text-xs underline"
                  aria-label={`Remove ${hours(entry.minutes)} on ${day(entry.workDate)}`}
                  onClick={() => {
                    if (window.confirm("Remove this time entry?")) void action.run(() => send(`time/${entry.id}`, "DELETE"), "Removed.");
                  }}>
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
      <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
        <Field label="Date"><Input type="date" name="workDate" required /></Field>
        <Field label="Hours"><Input type="number" name="hours" required min={0.25} max={24} step={0.25} /></Field>
        <Field label="What was done"><Input name="note" maxLength={500} /></Field>
        <Button variant="outline" size="sm" disabled={action.busy}>Log time</Button>
      </form>
      <Status error={action.error} message={action.message} />
    </section>
  );
}

type Links = { items: { id: string; label: string; expiresAt: string; lastViewedAt: string | null }[] };

export function PortalAccess({ projectId }: { projectId: string }) {
  const { data, error, refresh } = useLive<Links>(`${API}/projects/${projectId}/portal`);
  const action = useAction(refresh);
  const [link, setLink] = useState<string | null>(null);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void action.run(async () => {
      const result = await send<{ link: string }>(`projects/${projectId}/portal`, "POST", {
        label: form.get("label"),
        days: Number(form.get("days")),
      });
      setLink(result.link);
    }, "Link created.");
  };
  return (
    <section aria-label="Client view" className="space-y-2">
      <h2 className="text-sm font-semibold">Client view</h2>
      <p className="text-sm text-muted-foreground">
        A read-only page showing the project name, status, delivery, deadline and milestones. Anyone with the link can open it
        until it expires or you revoke it.
      </p>
      {!data ? <Loading error={error} /> : (
        <ul className="space-y-1">
          {data.items.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="flex-1">
                {item.label} · expires {day(item.expiresAt)} · {item.lastViewedAt ? `last opened ${day(item.lastViewedAt)}` : "not opened yet"}
              </span>
              <Button variant="unstyled" size="none" type="button" className="text-xs text-destructive underline"
                aria-label={`Revoke link for ${item.label}`}
                onClick={() => {
                  if (window.confirm("Revoke this link? It stops working immediately.")) {
                    void action.run(() => send(`portal/${item.id}`, "DELETE"), "Revoked.").then(() => setLink(null));
                  }
                }}>
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
        <Field label="Who it is for"><Input name="label" required maxLength={120} /></Field>
        <Field label="Days it works"><Input type="number" name="days" required min={1} max={180} defaultValue={30} /></Field>
        <Button variant="outline" size="sm" disabled={action.busy}>Create client link</Button>
      </form>
      {link ? (
        <Field label="Copy this link now; it is not shown again">
          <Input readOnly value={link} onFocus={(event) => event.target.select()} />
        </Field>
      ) : null}
      <Status error={action.error} message={action.message} />
    </section>
  );
}
