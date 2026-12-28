"use client";

import Link from "next/link";
import { useState } from "react";
import { ProjectList, type ProjectSummary } from "./ProjectsClient";
import { API, Empty, Loading, buttonClass, formatWhen, humanize, useLive } from "./ui";

type Feed = { columns: { id: string; name: string }[]; tasks: { id: string; title: string; columnId: string; dueAt: string | null }[]; timeZone: string };
type Calendar = { items: { key: string; kind: string; title: string; startsAt: string; href: string; type: string }[]; timeZone: string };

export function ClientTasksTab({ clientId }: { clientId: string }) {
  const board = useLive<Feed>(`${API}/tasks?clientId=${encodeURIComponent(clientId)}`);
  if (!board.data) return <Loading error={board.error} />;
  const { tasks, columns, timeZone } = board.data;
  return (
    <div className="space-y-3">
      <Link className={buttonClass} href={`/tasks?new=1&clientId=${clientId}`}>Add task</Link>
      {tasks.length === 0 ? <Empty>No tasks for this client yet.</Empty> : null}
      <ul className="space-y-2">
        {tasks.map((task) => (
          <li key={task.id} className="rounded-md border border-border p-2 text-sm">
            <Link className="font-medium hover:underline" href={`/tasks?task=${task.id}&clientId=${clientId}`}>{task.title}</Link>
            <p className="text-xs text-muted-foreground">
              {columns.find((c) => c.id === task.columnId)?.name} · due {formatWhen(task.dueAt, timeZone)}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ClientMeetingsTab({ clientId }: { clientId: string }) {
  // A 13-month window around today keeps the query bounded.
  const day = 86_400_000;
  const [midnight] = useState(() => Math.floor(Date.now() / day) * day);
  const query = new URLSearchParams({
    clientId,
    from: new Date(midnight - 200 * day).toISOString(),
    to: new Date(midnight + 190 * day).toISOString(),
  });
  const feed = useLive<Calendar>(`${API}/calendar?${query}`, 30_000);
  if (!feed.data) return <Loading error={feed.error} />;
  const events = feed.data.items.filter((item) => item.kind === "event");
  return (
    <div className="space-y-3">
      <Link className={buttonClass} href={`/calendar?new=1&clientId=${clientId}`}>Schedule meeting</Link>
      {events.length === 0 ? <Empty>No meetings or events for this client.</Empty> : null}
      <ul className="space-y-2">
        {events.map((item) => (
          <li key={item.key} className="rounded-md border border-border p-2 text-sm">
            <Link className="font-medium hover:underline" href={item.href}>{item.title}</Link>
            <p className="text-xs text-muted-foreground">{humanize(item.type)} · {formatWhen(item.startsAt, feed.data!.timeZone)}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ClientProjectsTab({ clientId }: { clientId: string }) {
  const feed = useLive<{ items: ProjectSummary[] }>(`${API}/projects?clientId=${encodeURIComponent(clientId)}`);
  if (!feed.data) return <Loading error={feed.error} />;
  return (
    <div className="space-y-3">
      <Link className={buttonClass} href={`/projects?new=1&clientId=${clientId}`}>New project</Link>
      {feed.data.items.length === 0 ? <Empty>No projects for this client yet.</Empty> : null}
      <ProjectList items={feed.data.items} />
    </div>
  );
}
