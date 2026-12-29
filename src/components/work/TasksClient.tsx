"use client";

import { retentionDays } from "@/lib/workspace-general";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useState } from "react";
import { Board } from "./Board";
import { ClientPicker } from "./ClientPicker";
import { API, ChecklistEditor, Field, Files, Loading, Modal, PageHeader, Status, formatWhen, fromLocalInput, humanize, inputClass, send, toLocalInput, useAction, useLive, useOptions, type Options } from "./ui";

type Task = {
  id: string; title: string; description: string | null; columnId: string; version: number; dueAt: string | null;
  priority: string; clientId: string | null; projectId: string | null; assigneeId: string | null;
  client: { brandName: string } | null; assignee: { name: string } | null;
  checklist: { id: string; label: string; checked: boolean }[];
};
type TaskDetail = Task & {
  comments: { id: string; body: string; createdAt: string; author: { name: string } }[];
  files: { id: string; name: string; sizeBytes: number }[];
};
type BoardData = { columns: { id: string; name: string; version: number }[]; tasks: Task[]; timeZone: string };
const PRIORITY_STYLE: Record<string, { badge: string; border: string }> = {
  HOT: { badge: "bg-red-500/15 text-red-700 dark:text-red-300", border: "border-l-4 border-l-red-500" },
  WARM: { badge: "bg-amber-500/15 text-amber-800 dark:text-amber-300", border: "border-l-4 border-l-amber-500" },
  COLD: { badge: "bg-slate-500/15 text-slate-700 dark:text-slate-300", border: "border-l-4 border-l-slate-400" },
};

export function TasksClient({ initialTaskId, initialNew, initialClientId }: { initialTaskId: string; initialNew: boolean; initialClientId: string }) {
  const [filters, setFilters] = useState({ assigneeId: "", clientId: initialClientId, priority: "", due: "", mine: "" });
  const [openId, setOpenId] = useState(initialTaskId);
  const [creating, setCreating] = useState(initialNew);
  const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value)).toString();
  const board = useLive<BoardData>(`${API}/tasks?${query}`);
  const options = useOptions();
  const action = useAction(board.refresh);
  // Optimistic placement, discarded as soon as the server data changes.
  const [moved, setMoved] = useState<{ base: BoardData; tasks: Task[] } | null>(null);
  const [renaming, setRenaming] = useState(false);
  // Versions confirmed by our own moves, so a quick second move is not stale.
  const [versions, setVersions] = useState<Record<string, number>>({});

  if (!board.data) return <Loading error={board.error} />;
  const data = board.data;
  const tasks = moved?.base === data ? moved.tasks : data.tasks;
  const columns = data.columns.map((column) => ({
    id: column.id,
    title: column.name,
    items: tasks.filter((task) => task.columnId === column.id),
  }));

  async function onMove(task: Task, columnId: string, index: number) {
    const rest = tasks.filter((t) => t.id !== task.id);
    const target = rest.filter((t) => t.columnId === columnId);
    target.splice(index, 0, { ...task, columnId });
    setMoved({ base: data, tasks: [...rest.filter((t) => t.columnId !== columnId), ...target] });
    const ok = await action.run(async () => {
      const saved = await send<{ version: number }>(`tasks/${task.id}/move`, "POST", {
        expectedVersion: Math.max(task.version, versions[task.id] ?? 0),
        columnId,
        index,
      });
      setVersions((current) => ({ ...current, [task.id]: saved.version }));
    }, "Moved.");
    if (!ok) {
      setMoved(null);
      board.refresh();
    }
  }

  const set = (name: keyof typeof filters, value: string) => setFilters((f) => ({ ...f, [name]: value }));

  return (
    <div className="space-y-4">
      <PageHeader title="Tasks" hint={`Shared board. Times shown in ${data.timeZone}.`}>
        <Button variant="outline" size="sm" type="button" onClick={() => setRenaming(true)}>Rename columns</Button>
        <Button size="sm" type="button" onClick={() => setCreating(true)}>New task</Button>
      </PageHeader>

      <div className="flex flex-wrap gap-2" role="group" aria-label="Task filters">
        <label className="flex items-center gap-1.5 text-sm">
          <input type="checkbox" checked={filters.mine === "1"} onChange={(e) => set("mine", e.target.checked ? "1" : "")} />
          My tasks
        </label>
        <NativeSelect aria-label="Assignee" className={`${inputClass} !w-auto`} value={filters.assigneeId} onChange={(e) => set("assigneeId", e.target.value)}>
          <option value="">Any assignee</option>
          {options?.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </NativeSelect>
        <NativeSelect aria-label="Client" className={`${inputClass} !w-auto`} value={filters.clientId} onChange={(e) => set("clientId", e.target.value)}>
          <option value="">Any client</option>
          {options?.clients.map((c) => <option key={c.id} value={c.id}>{c.brandName}</option>)}
        </NativeSelect>
        <NativeSelect aria-label="Priority" className={`${inputClass} !w-auto`} value={filters.priority} onChange={(e) => set("priority", e.target.value)}>
          <option value="">Any priority</option>
          {["HOT", "WARM", "COLD"].map((p) => <option key={p} value={p}>{humanize(p)}</option>)}
        </NativeSelect>
        <NativeSelect aria-label="Due date" className={`${inputClass} !w-auto`} value={filters.due} onChange={(e) => set("due", e.target.value)}>
          <option value="">Any due date</option>
          <option value="week">Due this week or overdue</option>
        </NativeSelect>
      </div>

      <Status error={action.error ?? board.error} />

      <Board
        columns={columns}
        busy={action.busy}
        label={(task) => task.title}
        onMove={onMove}
        cardClass={(task) => PRIORITY_STYLE[task.priority]?.border ?? ""}
        render={(task) => {
          const overdue = task.dueAt && task.columnId !== "done" && new Date(task.dueAt) < new Date();
          return (
            <>
              <Button variant="unstyled" size="none" type="button" className="text-left text-sm font-medium underline-offset-2 hover:underline" onClick={() => setOpenId(task.id)}>
                {task.title}
              </Button>
              <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <span className={`rounded-full px-1.5 py-0.5 text-[11px] font-medium ${PRIORITY_STYLE[task.priority]?.badge ?? ""}`}>{humanize(task.priority)}</span>
                <span>{[task.client?.brandName, task.assignee?.name ?? "Unassigned"].filter(Boolean).join(" · ")}</span>
              </p>
              {task.dueAt ? (
                <p className={`text-xs ${overdue ? "font-medium text-destructive" : "text-muted-foreground"}`}>
                  {overdue ? "Overdue: " : "Due: "}{formatWhen(task.dueAt, data.timeZone)}
                </p>
              ) : null}
              {task.checklist.length ? (
                <p className="text-xs text-muted-foreground">{task.checklist.filter((i) => i.checked).length}/{task.checklist.length} checked</p>
              ) : null}
            </>
          );
        }}
      />

      {renaming ? (
        <Modal title="Rename columns" onClose={() => setRenaming(false)}>
          {data.columns.map((column) => (
            <form
              key={column.id}
              className="flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const name = String(new FormData(event.currentTarget).get("name"));
                void action.run(() => send(`columns/${column.id}`, "PATCH", { expectedVersion: column.version, name }), "Renamed.");
              }}
            >
              <Input name="name" aria-label={`Name for ${column.name}`} defaultValue={column.name} className={inputClass} maxLength={60} required />
              <Button variant="outline" size="sm">Save</Button>
            </form>
          ))}
          <Status error={action.error} message={action.message} />
        </Modal>
      ) : null}

      {creating && options ? (
        <Modal title="New task" onClose={() => setCreating(false)}>
          <TaskForm options={options} zone={data.timeZone} clientId={filters.clientId} onSaved={() => { setCreating(false); board.refresh(); }} />
        </Modal>
      ) : null}

      {openId && options ? (
        <TaskModal id={openId} options={options} zone={data.timeZone} onClose={() => setOpenId("")} onChange={board.refresh} />
      ) : null}
    </div>
  );
}

function TaskForm({ task, options, zone, clientId, onSaved }: { task?: Task; options: Options; zone: string; clientId?: string; onSaved: () => void }) {
  const action = useAction(onSaved);
  // The version captured when editing began, so a concurrent change is reported.
  const [version] = useState(task?.version);
  return (
    <form
      className="grid gap-3 sm:grid-cols-2"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const value = (name: string) => String(form.get(name) ?? "").trim();
        const body = {
          title: value("title"),
          description: value("description") || null,
          clientId: value("clientId") || null,
          projectId: value("projectId") || null,
          assigneeId: value("assigneeId") || null,
          dueAt: fromLocalInput(value("dueAt"), zone),
          priority: value("priority"),
        };
        void action.run(() =>
          task ? send(`tasks/${task.id}`, "PATCH", { ...body, expectedVersion: version }) : send("tasks", "POST", body),
        );
      }}
    >
      <div className="sm:col-span-2"><Field label="Title"><Input name="title" required maxLength={200} defaultValue={task?.title} className={inputClass} /></Field></div>
      <div className="sm:col-span-2"><Field label="Description"><Textarea name="description" rows={3} defaultValue={task?.description ?? ""} className={inputClass} /></Field></div>
      <Field label="Assignee">
        <NativeSelect name="assigneeId" defaultValue={task?.assigneeId ?? ""} className={inputClass}>
          <option value="">Unassigned</option>
          {options.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </NativeSelect>
      </Field>
      <Field label="Due"><Input type="datetime-local" name="dueAt" defaultValue={toLocalInput(task?.dueAt, zone)} className={inputClass} /></Field>
      <Field label="Client (type to search)">
        <ClientPicker
          value={task?.clientId ?? clientId ?? ""}
          initialLabel={options.clients.find((c) => c.id === (task?.clientId ?? clientId))?.brandName ?? ""}
        />
      </Field>
      <Field label="Project">
        <NativeSelect name="projectId" defaultValue={task?.projectId ?? ""} className={inputClass}>
          <option value="">None</option>
          {options.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </NativeSelect>
      </Field>
      <Field label="Priority">
        <NativeSelect name="priority" defaultValue={task?.priority ?? "WARM"} className={inputClass}>
          {["HOT", "WARM", "COLD"].map((p) => <option key={p} value={p}>{humanize(p)}</option>)}
        </NativeSelect>
      </Field>
      <div className="flex items-center gap-3 sm:col-span-2">
        <Button size="sm" disabled={action.busy}>{task ? "Save task" : "Create task"}</Button>
        <Status error={action.error} message={action.message} />
      </div>
    </form>
  );
}

function TaskModal({ id, options, zone, onClose, onChange }: { id: string; options: Options; zone: string; onClose: () => void; onChange: () => void }) {
  const detail = useLive<TaskDetail>(`${API}/tasks/${encodeURIComponent(id)}`);
  const [body, setBody] = useState("");
  const [mentions, setMentions] = useState<string[]>([]);
  const refresh = () => { detail.refresh(); onChange(); };
  const action = useAction(refresh);
  const task = detail.data;
  return (
    <Modal title={task?.title ?? "Task"} onClose={onClose}>
      {!task ? (
        <Loading error={detail.error} />
      ) : (
        <>
          <TaskForm task={task} options={options} zone={zone} onSaved={refresh} />
          <ChecklistEditor items={task.checklist} addPath={`tasks/${task.id}/checklist`} onChange={refresh} />
          <section aria-label="Comments" className="space-y-2">
            <h3 className="text-sm font-semibold">Comments</h3>
            {task.comments.map((comment) => (
              <div key={comment.id} className="rounded-md border border-border p-2 text-sm">
                <p className="text-xs text-muted-foreground">{comment.author.name} · {formatWhen(comment.createdAt, zone)}</p>
                <p className="whitespace-pre-wrap">{comment.body}</p>
              </div>
            ))}
            <form
              className="space-y-2"
              onSubmit={(event) => {
                event.preventDefault();
                void action
                  .run(() => send(`tasks/${task.id}/comments`, "POST", { body, mentionUserIds: mentions }), "Comment added.")
                  .then((ok) => { if (ok) { setBody(""); setMentions([]); } });
              }}
            >
              <Textarea aria-label="New comment" required value={body} onChange={(e) => setBody(e.target.value)} className={inputClass} rows={2} />
              <fieldset className="flex flex-wrap gap-3 text-xs">
                <legend className="text-muted-foreground">Mention</legend>
                {options.members.map((m) => (
                  <label key={m.id} className="flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={mentions.includes(m.id)}
                      onChange={(e) => setMentions((list) => (e.target.checked ? [...list, m.id] : list.filter((x) => x !== m.id)))}
                    />
                    {m.name}
                  </label>
                ))}
              </fieldset>
              <Button variant="outline" size="sm" disabled={action.busy}>Comment</Button>
            </form>
          </section>
          <Files parent="taskId" id={task.id} files={task.files} onChange={refresh} />
          <Button variant="unstyled" size="none"
            type="button"
            className="text-sm text-destructive underline"
            onClick={() => {
              if (!window.confirm(`Move this task to Trash? It can be restored for ${retentionDays()} days.`)) return;
              void action
                .run(() => send("trash/delete", "POST", { entityType: "Task", id: task.id, expectedVersion: task.version }))
                .then((ok) => ok && onClose());
            }}
          >
            Move to Trash
          </Button>
          <Status error={action.error} message={action.message} />
        </>
      )}
    </Modal>
  );
}
