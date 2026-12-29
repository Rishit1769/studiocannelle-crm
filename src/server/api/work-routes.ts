import { z } from "zod";
import { updateClientSchema } from "@/lib/validation/clients";
import * as v from "@/lib/validation/work";
import { listActiveMembers, updateClient } from "@/server/services/clients";
import { WorkError, actorTimeZone } from "@/server/services/work/common";
import * as events from "@/server/services/work/events";
import * as followups from "@/server/services/work/followups";
import * as notifications from "@/server/services/work/notifications";
import * as push from "@/server/services/work/push";
import { getPipeline, getPipelineColumn, getStaleDays, reorderPipeline, setStaleDays, type PipelineSort } from "@/server/services/work/pipeline";
import { assertPipelineStageAllowed, getAllowedPipelineStages } from "@/server/services/work/pipeline-views";
import * as touches from "@/server/services/work/touches";
import { CLIENT_STAGES } from "@/lib/validation/clients";
import { reschedule } from "@/server/services/work/reschedule";
import * as notes from "@/server/services/work/notes";
import * as tasks from "@/server/services/work/tasks";
import * as trash from "@/server/services/work/trash";
import { resolveAttachmentStorage } from "@/server/storage";
import type { Routes } from "./router";

const trashTarget = z.strictObject({
  entityType: z.enum(trash.WORK_TRASH_TYPES),
  id: z.string().min(1).max(191),
  expectedVersion: z.number().int().min(0),
  password: z.string().max(256).optional(),
});

function dateParam(query: URLSearchParams, name: string): Date {
  const date = new Date(query.get(name) ?? "");
  if (Number.isNaN(date.getTime())) throw new WorkError(400, "INVALID_INPUT", `A valid ${name} date is required.`);
  return date;
}

const param = (query: URLSearchParams, name: string) => query.get(name)?.slice(0, 191) || undefined;

export const workRoutes: Routes = {
  // Lookups used by forms
  "GET options": async ({ db }) => {
    const [members, clients, projects, services] = await Promise.all([
      listActiveMembers(db),
      db.client.findMany({ where: { deletedAt: null }, select: { id: true, brandName: true, clientCode: true }, orderBy: { brandName: "asc" }, take: 5000 }),
      db.project.findMany({ where: { deletedAt: null, client: { deletedAt: null } }, select: { id: true, name: true }, orderBy: { name: "asc" }, take: 1000 }),
      db.service.findMany({ select: { id: true, key: true, name: true }, orderBy: { position: "asc" } }),
    ]);
    return { members: members.members, clients, projects, services };
  },

  "GET notes": async ({ db, actor, query }) => ({ ...await notes.listNotes(db, param(query, "clientId"), z.coerce.number().int().min(1).max(10000).parse(query.get("page") ?? 1)), timeZone: await actorTimeZone(db, actor.userId) }),
  "POST notes": ({ db, actor, body }) => notes.createNote(db, actor, notes.createNoteSchema.parse(body)),
  "PATCH notes/:": ({ db, actor, params, body }) => notes.updateNote(db, actor, params[0]!, notes.updateNoteSchema.parse(body)),

  "GET followups": ({ db, actor, query }) => followups.listFollowUps(db, actor, { view: query.get("view") ?? undefined, ownerId: param(query, "ownerId") }),
  "PATCH followups/:": ({ db, actor, params, body }) => updateClient(db, actor, params[0]!, updateClientSchema.parse(body)),
  "POST followups/:/complete": ({ db, actor, params, body }) => updateClient(db, actor, params[0]!, updateClientSchema.parse(body), { completeFollowUp: true }),
  "GET followups/completed": async ({ db, actor, query }) => {
    const page = z.coerce.number().int().min(1).max(10000).parse(query.get("page") ?? 1);
    const where = { client: { deletedAt: null, ...(query.get("ownerId") ? { ownerId: param(query, "ownerId") } : {}) } };
    const [items, total] = await Promise.all([db.followUpCompletion.findMany({ where, include: { client: { select: { id: true, brandName: true } }, actor: { select: { name: true } } }, orderBy: [{ completedAt: "desc" }, { id: "desc" }], take: 50, skip: (page - 1) * 50 }), db.followUpCompletion.count({ where })]);
    return { items, total, timeZone: await actorTimeZone(db, actor.userId) };
  },

  // Tasks
  "GET tasks": ({ db, actor, query }) =>
    tasks.getBoard(db, actor, {
      assigneeId: query.get("mine") === "1" ? actor.userId : param(query, "assigneeId"),
      clientId: param(query, "clientId"),
      priority: ["HOT", "WARM", "COLD"].includes(query.get("priority") ?? "") ? query.get("priority")! : undefined,
      due: param(query, "due"),
    }),
  "POST tasks": ({ db, actor, body }) => tasks.createTask(db, actor, v.taskCreateSchema.parse(body)),
  "GET tasks/:": ({ db, params }) => tasks.getTask(db, params[0]!),
  "PATCH tasks/:": ({ db, actor, params, body }) => tasks.updateTask(db, actor, params[0]!, v.taskUpdateSchema.parse(body)),
  "POST tasks/:/move": ({ db, actor, params, body }) => tasks.moveTask(db, actor, params[0]!, v.taskMoveSchema.parse(body)),
  "POST tasks/:/checklist": ({ db, actor, params, body }) =>
    tasks.addChecklistItem(db, actor, { taskId: params[0]! }, v.checklistAddSchema.parse(body).label),
  "POST tasks/:/comments": ({ db, actor, params, body }) => tasks.addTaskComment(db, actor, params[0]!, v.commentSchema.parse(body)),
  "PATCH checklist/:": ({ db, actor, params, body }) =>
    tasks.setChecklistItem(db, actor, params[0]!, v.checklistToggleSchema.parse(body).checked),
  "DELETE checklist/:": ({ db, actor, params }) => tasks.setChecklistItem(db, actor, params[0]!, null),
  "PATCH columns/:": ({ db, actor, params, body }) => tasks.renameColumn(db, actor, params[0]!, v.columnRenameSchema.parse(body)),

  // Calendar
  "GET calendar": ({ db, actor, query }) =>
    events.getCalendar(db, actor, {
      from: dateParam(query, "from"),
      to: dateParam(query, "to"),
      memberId: param(query, "memberId"),
      clientId: param(query, "clientId"),
      type: param(query, "type"),
    }),
  "POST calendar/reschedule": ({ db, actor, body }) => reschedule(db, actor, v.rescheduleSchema.parse(body)),
  "POST events": ({ db, actor, body }) => events.createEvent(db, actor, v.eventCreateSchema.parse(body)),
  "GET events/:": ({ db, params }) => events.getEvent(db, params[0]!),
  "PATCH events/:": ({ db, actor, params, body }) => events.updateEvent(db, actor, params[0]!, v.eventUpdateSchema.parse(body)),

  // Pipeline: views are enforced from the signed-in account on every request.
  "GET pipeline": async ({ db, actor, query }) => {
    const stages = await getAllowedPipelineStages(db, actor);
    return getPipeline(db, actor, { ownerId: query.get("mine") === "1" ? actor.userId : param(query, "ownerId"), staleOnly: query.get("stale") === "1", stages });
  },
  "GET pipeline/stages": async ({ db, actor }) => {
    const stages = await getAllowedPipelineStages(db, actor);
    return { stages, staleDays: await getStaleDays(db), timeZone: await actorTimeZone(db, actor.userId) };
  },
  "GET pipeline/column/:": async ({ db, actor, params, query }) => {
    const stage = params[0]!;
    if (!(CLIENT_STAGES as readonly string[]).includes(stage)) throw new WorkError(400, "INVALID_STAGE", "Unknown pipeline stage.");
    const allowed = await getAllowedPipelineStages(db, actor);
    const sortRaw = query.get("sort") ?? "priority";
    return getPipelineColumn(db, actor, {
      stage: stage as (typeof CLIENT_STAGES)[number],
      ownerId: query.get("mine") === "1" ? actor.userId : param(query, "ownerId"),
      staleOnly: query.get("stale") === "1",
      q: query.get("q")?.slice(0, 200) ?? "",
      sort: (["priority", "latest", "oldest", "az"].includes(sortRaw) ? sortRaw : "priority") as PipelineSort,
      offset: Number(query.get("offset") ?? 0) || 0,
      limit: Number(query.get("limit") ?? 50) || 50,
      allowedStages: allowed,
    });
  },
  "POST pipeline/:/move": async ({ db, actor, params, body }) => {
    const input = v.stageMoveSchema.parse(body);
    await assertPipelineStageAllowed(db, actor, input.stage);
    await updateClient(db, actor, params[0]!, input);
  },
  "POST clients/:/touch": async ({ db, actor, params, body }) => {
    const input = z.strictObject({
      kind: z.enum(touches.CLIENT_TOUCH_KINDS),
      checked: z.boolean(),
    }).parse(body);
    return touches.setClientTouch(db, actor, params[0]!, input);
  },
  "GET client-options": async ({ db, query }) => {
    const q = (query.get("q") ?? "").trim().slice(0, 120);
    const rows = await db.client.findMany({
      where: {
        deletedAt: null,
        ...(q
          ? {
              OR: [
                { brandName: { contains: q } },
                { clientCode: { contains: q } },
                { contacts: { some: { deletedAt: null, OR: [{ name: { contains: q } }, { email: { contains: q } }, { phone: { contains: q } }] } } },
              ],
            }
          : {}),
      },
      orderBy: { brandName: "asc" },
      take: 20,
      select: { id: true, brandName: true, clientCode: true },
    });
    return { items: rows };
  },
  "POST pipeline/:/reorder": async ({ db, actor, params, body }) => {
    const input = z.strictObject({
      expectedVersion: z.number().int().min(0),
      index: z.number().int().min(0).max(100_000),
    }).parse(body);
    return reorderPipeline(db, actor, params[0]!, input);
  },

  // Notifications
  "GET notifications": ({ db, actor }) => notifications.listNotifications(db, actor),
  "POST notifications/read": async ({ db, actor, body }) => {
    const input = z.strictObject({ id: z.string().max(191).nullable(), read: z.boolean() }).parse(body);
    await notifications.markNotifications(db, actor, input.id, input.read);
  },
  "GET preferences": async ({ db, actor }) => {
    const vapid = push.webPushConfig();
    return {
      preferences: await notifications.getPreferences(db, actor),
      staleDays: await getStaleDays(db),
      emailConfigured: Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM),
      pushConfigured: Boolean(vapid),
      pushPublicKey: vapid?.publicKey ?? null,
      pushSubscriptions: await push.countPushSubscriptions(db, actor),
    };
  },
  "PUT preferences": ({ db, actor, body }) => notifications.savePreferences(db, actor, v.preferenceSchema.parse(body)),
  "PUT stale-days": ({ db, actor, body }) => setStaleDays(db, actor, v.staleDaysSchema.parse(body).staleDays),
  "GET push/config": async () => {
    const vapid = push.webPushConfig();
    return { enabled: Boolean(vapid), publicKey: vapid?.publicKey ?? null };
  },
  "POST push/subscribe": ({ db, actor, body }) =>
    push.subscribePush(db, actor, z.strictObject({
      endpoint: z.string().trim().min(1).max(4096),
      keys: z.strictObject({ p256dh: z.string().trim().min(1).max(255), auth: z.string().trim().min(1).max(255) }),
      expirationTime: z.number().nullable().optional(),
      userAgent: z.string().max(300).nullable().optional(),
    }).parse(body)),
  "POST push/unsubscribe": ({ db, actor, body }) => {
    const input = z.strictObject({ endpoint: z.string().trim().min(1).max(4096).optional() }).parse(body);
    return push.unsubscribePush(db, actor, input.endpoint);
  },

  // Trash for tasks, events, proposals and projects
  "GET trash": ({ db }) => trash.listWorkTrash(db),
  "POST trash/delete": ({ db, actor, body }) => {
    const input = trashTarget.parse(body);
    return trash.softDeleteWork(db, actor, input.entityType, input.id, input.expectedVersion);
  },
  "POST trash/restore": ({ db, actor, body }) => {
    const input = trashTarget.parse(body);
    return trash.restoreWork(db, actor, input.entityType, input.id, input.expectedVersion);
  },
  "POST trash/purge": ({ db, actor, body }) => {
    const input = trashTarget.parse(body);
    return trash.purgeWork(
      db,
      actor,
      { type: input.entityType, id: input.id, expectedVersion: input.expectedVersion, password: input.password ?? "" },
      resolveAttachmentStorage,
    );
  },
};
