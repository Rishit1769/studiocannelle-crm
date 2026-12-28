"use client";

import { DELIVERY_STATUSES } from "@/lib/validation/extras";
import { retentionDays } from "@/lib/workspace-general";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { PortalAccess, TimeLog } from "./ProjectExtras";
import type { ProjectSummary } from "./ProjectsClient";
import { API, ChecklistEditor, Field, Files, Loading, PageHeader, Status, buttonClass, formatWhen, fromLocalInput, humanize, inputClass, send, toLocalInput, useAction, useLive, useOptions } from "./ui";

type Milestone = { id: string; title: string; dueAt: string | null; state: string; version: number };
type Project = ProjectSummary & {
  deliveryStatus: string;
  milestones: Milestone[];
  checklist: { id: string; label: string; checked: boolean }[];
  tasks: { id: string; title: string; columnId: string; dueAt: string | null }[];
  files: { id: string; name: string; sizeBytes: number }[];
};

export function ProjectDetail({ id }: { id: string }) {
  const router = useRouter();
  const detail = useLive<Project>(`${API}/projects/${encodeURIComponent(id)}`);
  const options = useOptions();
  const action = useAction(detail.refresh);
  // The version captured when the form was opened, so concurrent edits are reported.
  const [editing, setEditing] = useState<number | null>(null);
  const project = detail.data;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (!project) return <Loading error={detail.error} />;

  return (
    <div className="space-y-5">
      <Link href="/projects" className="text-sm underline">← All projects</Link>
      <PageHeader
        title={project.name}
        hint={`${project.client.brandName} · ${project.owner.name} · ${humanize(project.status)} · delivery ${humanize(project.deliveryStatus)} · deadline ${formatWhen(project.deadline, zone)}`}
      >
        <Link className={buttonClass} href={`/clients/${project.client.id}`}>Open client</Link>
        <Button variant="outline" size="sm" type="button" onClick={() => setEditing(editing === null ? project.version : null)}>
          {editing === null ? "Edit project" : "Cancel edit"}
        </Button>
      </PageHeader>
      <div>
        <progress className="w-full" max={100} value={project.progress.percent} aria-label="Project progress" />
        <p className="text-sm text-muted-foreground">
          {project.progress.done} of {project.progress.total} checklist items, milestones and tasks done
        </p>
      </div>

      {editing !== null && options ? (
        <form
          className="grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-2"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            void action
              .run(() =>
                send(`projects/${project.id}`, "PATCH", {
                  expectedVersion: editing,
                  name: form.get("name"),
                  ownerId: form.get("ownerId"),
                  status: form.get("status"),
                  deliveryStatus: form.get("deliveryStatus"),
                  deadline: fromLocalInput(String(form.get("deadline") ?? ""), zone),
                }),
              )
              .then((ok) => ok && setEditing(null));
          }}
        >
          <Field label="Name"><Input name="name" required maxLength={200} defaultValue={project.name} className={inputClass} /></Field>
          <Field label="Owner">
            <NativeSelect name="ownerId" defaultValue={project.ownerId} className={inputClass}>
              {options.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </NativeSelect>
          </Field>
          <Field label="Status">
            <NativeSelect name="status" defaultValue={project.status} className={inputClass}>
              {["ONBOARDING", "ACTIVE", "ON_HOLD", "COMPLETED"].map((s) => <option key={s} value={s}>{humanize(s)}</option>)}
            </NativeSelect>
          </Field>
          <Field label="Delivery">
            <NativeSelect name="deliveryStatus" defaultValue={project.deliveryStatus} className={inputClass}>
              {DELIVERY_STATUSES.map((s) => <option key={s} value={s}>{humanize(s)}</option>)}
            </NativeSelect>
          </Field>
          <Field label="Deadline"><Input type="datetime-local" name="deadline" defaultValue={toLocalInput(project.deadline, zone)} className={inputClass} /></Field>
          <Button size="sm" disabled={action.busy}>Save project</Button>
        </form>
      ) : null}
      <Status error={action.error ?? detail.error} message={action.message} />

      <ChecklistEditor items={project.checklist} addPath={`projects/${project.id}/checklist`} onChange={detail.refresh} />

      <section aria-label="Milestones" className="space-y-2">
        <h2 className="text-sm font-semibold">Milestones</h2>
        <ul className="space-y-2">
          {project.milestones.map((milestone) => (
            <li key={milestone.id} className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2 text-sm">
              <span className="flex-1">
                {milestone.title}
                <span className="block text-xs text-muted-foreground">Due {formatWhen(milestone.dueAt, zone)}</span>
              </span>
              <NativeSelect
                aria-label={`State of ${milestone.title}`}
                className={`${inputClass} !w-auto`}
                value={milestone.state}
                disabled={action.busy}
                onChange={(e) =>
                  void action.run(() => send(`milestones/${milestone.id}`, "PATCH", { expectedVersion: milestone.version, state: e.target.value }))
                }
              >
                {["PENDING", "IN_PROGRESS", "DONE"].map((s) => <option key={s} value={s}>{humanize(s)}</option>)}
              </NativeSelect>
              <Button variant="unstyled" size="none" type="button" className="text-xs underline" aria-label={`Remove ${milestone.title}`} onClick={() => {
                if (window.confirm("Remove this milestone?")) void action.run(() => send(`milestones/${milestone.id}`, "DELETE"), "Removed.");
              }}>
                Remove
              </Button>
            </li>
          ))}
        </ul>
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const element = event.currentTarget;
            const form = new FormData(element);
            void action
              .run(() => send(`projects/${project.id}/milestones`, "POST", {
                title: form.get("title"),
                dueAt: fromLocalInput(String(form.get("dueAt") ?? ""), zone),
              }), "Milestone added.")
              .then((ok) => ok && element.reset());
          }}
        >
          <Input name="title" aria-label="New milestone title" required maxLength={200} className={`${inputClass} !w-auto flex-1`} />
          <Input name="dueAt" type="datetime-local" aria-label="New milestone due date" className={`${inputClass} !w-auto`} />
          <Button variant="outline" size="sm" disabled={action.busy}>Add milestone</Button>
        </form>
      </section>

      <section aria-label="Project tasks" className="space-y-2">
        <h2 className="text-sm font-semibold">Tasks</h2>
        <ul className="space-y-1">
          {project.tasks.map((task) => (
            <li key={task.id} className="text-sm">
              <Link className="underline" href={`/tasks?task=${task.id}`}>{task.title}</Link>
              <span className="text-xs text-muted-foreground"> {task.columnId === "done" ? "Done" : `due ${formatWhen(task.dueAt, zone)}`}</span>
            </li>
          ))}
        </ul>
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const element = event.currentTarget;
            const title = new FormData(element).get("title");
            void action
              .run(() => send("tasks", "POST", { title, projectId: project.id, clientId: project.client.id }), "Task added.")
              .then((ok) => ok && element.reset());
          }}
        >
          <Input name="title" aria-label="New project task" required maxLength={200} className={inputClass} />
          <Button variant="outline" size="sm" disabled={action.busy}>Add task</Button>
        </form>
      </section>

      <TimeLog projectId={project.id} />
      <PortalAccess projectId={project.id} />

      <Files parent="projectId" id={project.id} files={project.files} onChange={detail.refresh} />

      <Button variant="unstyled" size="none"
        type="button"
        className="text-sm text-destructive underline"
        onClick={() => {
          if (!window.confirm(`Move this project to Trash? It can be restored for ${retentionDays()} days.`)) return;
          void action
            .run(() => send("trash/delete", "POST", { entityType: "Project", id: project.id, expectedVersion: project.version }))
            .then((ok) => ok && router.push("/projects"));
        }}
      >
        Move to Trash
      </Button>
    </div>
  );
}
