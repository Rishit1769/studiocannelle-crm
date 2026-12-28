"use client";

import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Input } from "@/components/ui/input";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { API, Empty, Field, Loading, Modal, PageHeader, Status, formatWhen, fromLocalInput, humanize, inputClass, send, useAction, useLive, useOptions, type Options } from "./ui";

export type ProjectSummary = {
  id: string; name: string; status: string; deadline: string | null; version: number; ownerId: string;
  client: { id: string; brandName: string }; owner: { name: string };
  services: { service: { id: string; name: string } }[];
  progress: { done: number; total: number; percent: number };
};

export function ProjectList({ items }: { items: ProjectSummary[] }) {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <ul className="space-y-2">
      {items.map((project) => (
        <li key={project.id} className="rounded-lg border border-border bg-card p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <Link href={`/projects/${project.id}`} className="font-medium hover:underline">{project.name}</Link>
            <span className="text-xs text-muted-foreground">{humanize(project.status)}</span>
          </div>
          <p className="text-xs text-muted-foreground">
            {[project.client.brandName, project.owner.name, ...project.services.map((s) => s.service.name)].join(" · ")}
          </p>
          <p className="text-xs text-muted-foreground">Deadline: {formatWhen(project.deadline, zone)}</p>
          <progress className="mt-1 w-full" max={100} value={project.progress.percent} aria-label={`${project.name} progress`} />
          <p className="text-xs text-muted-foreground">{project.progress.done} of {project.progress.total} items done</p>
        </li>
      ))}
    </ul>
  );
}

export function ProjectsClient({ initialNew, clientId }: { initialNew: boolean; clientId: string }) {
  const [filters, setFilters] = useState({ status: "", mine: "" });
  const [creating, setCreating] = useState(initialNew);
  const query = new URLSearchParams(Object.entries({ ...filters, clientId }).filter(([, value]) => value)).toString();
  const feed = useLive<{ items: ProjectSummary[] }>(`${API}/projects?${query}`);
  const options = useOptions();

  return (
    <div className="space-y-4">
      <PageHeader title="Projects" hint="Delivery work for won clients.">
        <Button size="sm" type="button" onClick={() => setCreating(true)}>New project</Button>
      </PageHeader>
      <div className="flex flex-wrap items-center gap-3" role="group" aria-label="Project filters">
        <label className="flex items-center gap-1.5 text-sm">
          <input type="checkbox" checked={filters.mine === "1"} onChange={(e) => setFilters((f) => ({ ...f, mine: e.target.checked ? "1" : "" }))} />
          My projects
        </label>
        <NativeSelect aria-label="Status" className={`${inputClass} !w-auto`} value={filters.status} onChange={(e) => setFilters((f) => ({ ...f, status: e.target.value }))}>
          <option value="">Any status</option>
          {["ONBOARDING", "ACTIVE", "ON_HOLD", "COMPLETED"].map((s) => <option key={s} value={s}>{humanize(s)}</option>)}
        </NativeSelect>
      </div>
      {!feed.data ? (
        <Loading error={feed.error} />
      ) : feed.data.items.length === 0 ? (
        <Empty>No projects yet. One is created automatically when a deal is won.</Empty>
      ) : (
        <ProjectList items={feed.data.items} />
      )}
      {creating && options ? (
        <Modal title="New project" onClose={() => setCreating(false)}>
          <NewProject options={options} clientId={clientId} />
        </Modal>
      ) : null}
    </div>
  );
}

function NewProject({ options, clientId }: { options: Options; clientId: string }) {
  const router = useRouter();
  const action = useAction();
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <form
      className="grid gap-3 sm:grid-cols-2"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        void action.run(async () => {
          const project = await send<{ id: string }>("projects", "POST", {
            clientId: form.get("clientId"),
            name: form.get("name"),
            ownerId: form.get("ownerId"),
            deadline: fromLocalInput(String(form.get("deadline") ?? ""), zone),
            serviceIds: form.getAll("serviceIds"),
          });
          router.push(`/projects/${project.id}`);
        });
      }}
    >
      <Field label="Client">
        <NativeSelect name="clientId" required defaultValue={clientId} className={inputClass}>
          <option value="">Choose a client</option>
          {options.clients.map((c) => <option key={c.id} value={c.id}>{c.brandName}</option>)}
        </NativeSelect>
      </Field>
      <Field label="Project name"><Input name="name" required maxLength={200} className={inputClass} /></Field>
      <Field label="Owner">
        <NativeSelect name="ownerId" required className={inputClass}>
          {options.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </NativeSelect>
      </Field>
      <Field label="Deadline"><Input type="datetime-local" name="deadline" className={inputClass} /></Field>
      <fieldset className="flex flex-wrap gap-3 text-sm sm:col-span-2">
        <legend className="text-xs font-medium text-muted-foreground">Services</legend>
        {options.services.map((service) => (
          <label key={service.id} className="flex items-center gap-1">
            <input type="checkbox" name="serviceIds" value={service.id} />
            {service.name}
          </label>
        ))}
      </fieldset>
      <div className="flex items-center gap-3 sm:col-span-2">
        <Button size="sm" disabled={action.busy}>Create project</Button>
        <Status error={action.error} />
      </div>
    </form>
  );
}
