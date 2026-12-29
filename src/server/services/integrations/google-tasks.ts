import { updateTask } from "@/server/services/work/tasks";
import { visibleClient, WorkError, type Actor, type WorkDb } from "@/server/services/work/common";
import { accessToken, type GoogleConfig } from "./oauth";

const BASE = "https://tasks.googleapis.com/tasks/v1/lists/@default/tasks";
const MARKER = (taskId: string) => `[crm-task:${taskId}]`;

type RemoteTask = {
  id: string;
  title?: string;
  notes?: string;
  due?: string;
  status?: string;
  updated: string;
};
type LocalTask = {
  id: string;
  title: string;
  description: string | null;
  dueAt: Date | null;
  version: number;
  column: { terminal: boolean };
};

function api(config: GoogleConfig, token: string) {
  return async (method: string, path = "", body?: unknown): Promise<{ status: number; data: unknown }> => {
    const response = await config.fetch(`${BASE}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if ([404, 410].includes(response.status)) return { status: response.status, data: null };
    if (!response.ok) throw new WorkError(502, "PROVIDER_ERROR", `Google Tasks returned ${response.status}.`);
    return { status: response.status, data: response.status === 204 ? null : await response.json() };
  };
}

function notesFor(task: LocalTask): string {
  const body = task.description?.trim() ?? "";
  return body ? `${MARKER(task.id)}\n${body}` : MARKER(task.id);
}
function descriptionFrom(notes?: string): string | null {
  if (!notes) return null;
  const cleaned = notes.replace(/\[crm-task:[^\]]+\]\s*/g, "").trim();
  return cleaned || null;
}
function toRemote(task: LocalTask) {
  return {
    title: task.title.slice(0, 1024),
    notes: notesFor(task),
    due: task.dueAt ? task.dueAt.toISOString() : undefined,
    status: task.column.terminal ? "completed" : "needsAction",
  };
}

async function listRemote(call: (method: string, path?: string, body?: unknown) => Promise<{ status: number; data: unknown }>) {
  const result = await call("GET", "?showHidden=true&maxResults=100");
  const data = result.data as { items?: RemoteTask[] } | null;
  return data?.items ?? [];
}

/**
 * Two-way sync between the signed-in member's assigned CRM tasks and their
 * Google Tasks "default" list. A marker in the note plus a TaskSync mapping
 * makes retried creates idempotent and avoids duplicate tasks.
 */
export async function syncTasks(db: WorkDb, config: GoogleConfig, actor: Actor) {
  const call = api(config, await accessToken(db, config, actor.userId, "tasks"));
  const summary = { pushed: 0, pulled: 0, removed: 0, conflicts: 0 };
  const tasks = (await db.task.findMany({
    where: { deletedAt: null, AND: [visibleClient], assigneeId: actor.userId },
    include: { column: { select: { terminal: true } } },
  })) as LocalTask[];
  const mappings = await db.taskSync.findMany({ where: { userId: actor.userId } });
  let remoteItems: RemoteTask[] | null = null;
  const getRemoteItems = async () => {
    if (!remoteItems) remoteItems = await listRemote(call);
    return remoteItems;
  };

  for (const map of mappings) {
    const task = tasks.find((row) => row.id === map.taskId);
    if (task) continue;
    await call("DELETE", `/${map.externalId}`);
    await db.taskSync.delete({ where: { taskId_userId: { taskId: map.taskId, userId: actor.userId } } });
    summary.removed += 1;
  }

  for (const task of tasks) {
    const map = mappings.find((row: { taskId: string }) => row.taskId === task.id);
    const key = { taskId_userId: { taskId: task.id, userId: actor.userId } };
    if (!map) {
      const existing = (await getRemoteItems()).find((remote) => remote.notes?.includes(MARKER(task.id)));
      if (existing) {
        await db.taskSync.create({
          data: { taskId: task.id, userId: actor.userId, externalId: existing.id, externalUpdated: existing.updated, localVersion: task.version },
        });
        summary.pulled += 1;
        continue;
      }
      const created = await call("POST", "", toRemote(task));
      const remote = created.data as RemoteTask | null;
      if (!remote) continue;
      await db.taskSync.create({
        data: { taskId: task.id, userId: actor.userId, externalId: remote.id, externalUpdated: remote.updated, localVersion: task.version },
      });
      summary.pushed += 1;
      continue;
    }

    const remote = (await call("GET", `/${map.externalId}`)).data as RemoteTask | null;
    if (!remote) {
      const created = await call("POST", "", toRemote(task));
      const replacement = created.data as RemoteTask | null;
      if (!replacement) continue;
      await db.taskSync.update({
        where: key,
        data: { externalId: replacement.id, externalUpdated: replacement.updated, localVersion: task.version },
      });
      summary.pushed += 1;
      continue;
    }
    const remoteChanged = remote.updated !== map.externalUpdated;
    const localChanged = task.version !== map.localVersion;
    if (!remoteChanged && !localChanged) continue;
    if (localChanged) {
      // CRM edits win; write them back over the remote copy.
      const updated = await call("PATCH", `/${map.externalId}`, toRemote(task));
      const next = updated.data as RemoteTask | null;
      if (!next) continue;
      await db.taskSync.update({ where: key, data: { externalUpdated: next.updated, localVersion: task.version } });
      summary.pushed += 1;
      continue;
    }
    const next = await updateTask(db, actor, task.id, {
      expectedVersion: task.version,
      title: (remote.title || task.title).slice(0, 200),
      description: descriptionFrom(remote.notes),
      dueAt: remote.due ? new Date(remote.due) : null,
    });
    await db.taskSync.update({ where: key, data: { externalUpdated: remote.updated, localVersion: next.version } });
    summary.pulled += 1;
  }
  return summary;
}

export async function syncAllTasks(db: WorkDb, config: GoogleConfig) {
  const connections = await db.integrationConnection.findMany({
    where: { provider: "tasks", user: { state: "ACTIVE" } },
    select: { userId: true },
  });
  let failed = 0;
  for (const { userId } of connections) {
    try {
      await syncTasks(db, config, { userId });
    } catch (error) {
      failed += 1;
      console.error(JSON.stringify({ level: "error", at: "tasks-sync", userId, message: error instanceof Error ? error.message : "unknown" }));
    }
  }
  return { members: connections.length, failed };
}
