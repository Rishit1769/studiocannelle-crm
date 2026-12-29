import { getGeneral } from "./general";
import { CLIENT_STAGES, getCalendarDayBounds } from "@/lib/validation/clients";
import {
  canonicalTimeZone,
  clientFilterHref,
  clientStageLabel,
  toIso,
  type WorkspaceActor,
  type WorkspaceDb,
} from "./shared";

export type HomeScope = "shared" | "mine";

export type HomeFollowUpItem = {
  id: string;
  clientCode: string;
  brandName: string;
  stage: string;
  nextAction: string | null;
  nextActionAt: string | null;
  ownerName: string;
};

export type HomeActivityItem = {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  actorName: string | null;
  createdAt: string;
  href: string | null;
};

export type HomeOverview = {
  generatedAt: string;
  timeZone: string;
  scope: HomeScope;
  counts: {
    followUpsToday: number;
    overdue: number;
    openLeads: number;
    unreadCallNotes: number;
    needsTeamInput: number;
  };
  contactOverview: { total: number; attended: number; uncontacted: number; pending: number; upcoming: number; completed: number };
  links: {
    today: string;
    overdue: string;
    openLeads: string;
    unreadCallNotes: string;
    needsTeamInput: string;
  };
  todayItems: HomeFollowUpItem[];
  overdueItems: HomeFollowUpItem[];
  stageSnapshot: Array<{
    stage: string;
    label: string;
    count: number;
    href: string;
  }>;
  recentActivity: HomeActivityItem[];
};

const OPEN_STAGE_FILTER = { notIn: ["WON", "LOST"] };

const ACTIVITY_ENTITY_TYPES = ["Client", "Contact", "CallLog", "Comment", "GeneralNote", "Task", "TaskComment", "Event", "Proposal", "Project", "Milestone"];

function mapFollowUp(row: {
  id: string;
  clientCode: string;
  brandName: string;
  stage: string;
  nextAction: string | null;
  nextActionAt: Date | null;
  owner: { name: string };
}): HomeFollowUpItem {
  return {
    id: row.id,
    clientCode: row.clientCode,
    brandName: row.brandName,
    stage: row.stage,
    nextAction: row.nextAction,
    nextActionAt: toIso(row.nextActionAt),
    ownerName: row.owner.name,
  };
}

/**
 * Basic Home overview computed from the database using the signed-in member's
 * time zone for calendar-day boundaries. Task/meeting widgets are Phase 2 and
 * intentionally absent.
 */
export async function getHomeOverview(
  db: WorkspaceDb,
  actor: WorkspaceActor,
  options: { now?: Date; scope?: HomeScope } = {},
): Promise<HomeOverview> {
  const now = options.now ?? new Date();
  const scope: HomeScope = options.scope === "mine" ? "mine" : "shared";
  const user = await db.user.findUnique({
    where: { id: actor.userId },
    select: { timezone: true },
  });
  const timeZone = canonicalTimeZone(user?.timezone as string | null | undefined);
  const { start: todayStart, end: todayEnd } = getCalendarDayBounds(now, timeZone);

  const ownerFilter = scope === "mine" ? { ownerId: actor.userId } : {};
  const baseClientWhere = { deletedAt: null, ...ownerFilter };
  const openClientWhere = { ...baseClientWhere, stage: OPEN_STAGE_FILTER };
  const todayWhere = { ...openClientWhere, nextActionAt: { gte: todayStart, lt: todayEnd } };
  const overdueWhere = { ...openClientWhere, nextActionAt: { lt: todayStart } };
  const teamInputWhere = {
    ...baseClientWhere,
    callLogs: { some: { deletedAt: null, needsTeamInput: true } },
  };

  const ownerQuery = scope === "mine" ? actor.userId : undefined;
  const links = {
    today: clientFilterHref({ view: "today", ownerId: ownerQuery }),
    overdue: clientFilterHref({ view: "overdue", ownerId: ownerQuery }),
    openLeads: clientFilterHref({ view: "open", ownerId: ownerQuery }),
    unreadCallNotes: "/calls?unseen=true",
    needsTeamInput: clientFilterHref({ view: "team-input", ownerId: ownerQuery }),
  };

  const [
    followUpsToday,
    overdue,
    openLeads,
    unreadCallNotes,
    needsTeamInput,
    todayRows,
    overdueRows,
    stageGroups,
    activityRows,
    attended,
    pending,
    upcoming,
    completed,
  ] = await Promise.all([
    db.client.count({ where: todayWhere }),
    db.client.count({ where: overdueWhere }),
    db.client.count({ where: openClientWhere }),
    db.callLog.count({
      where: {
        deletedAt: null,
        client: { deletedAt: null },
        noteReads: { none: { userId: actor.userId } },
      },
    }),
    db.client.count({ where: teamInputWhere }),
    db.client.findMany({
      where: todayWhere,
      orderBy: [{ nextActionAt: "asc" }, { id: "asc" }],
      take: 5,
      select: {
        id: true,
        clientCode: true,
        brandName: true,
        stage: true,
        nextAction: true,
        nextActionAt: true,
        owner: { select: { name: true } },
      },
    }),
    db.client.findMany({
      where: overdueWhere,
      orderBy: [{ nextActionAt: "asc" }, { id: "asc" }],
      take: 5,
      select: {
        id: true,
        clientCode: true,
        brandName: true,
        stage: true,
        nextAction: true,
        nextActionAt: true,
        owner: { select: { name: true } },
      },
    }),
    db.client.groupBy({
      by: ["stage"],
      where: baseClientWhere,
      _count: { _all: true },
    }),
    db.activityLog.findMany({
      where: { entityType: { in: ACTIVITY_ENTITY_TYPES } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 8,
      select: {
        id: true,
        action: true,
        entityType: true,
        entityId: true,
        createdAt: true,
        actor: { select: { name: true } },
      },
    }),
    db.client.count({ where: { ...baseClientWhere, callLogs: { some: { deletedAt: null } } } }),
    db.client.count({ where: { ...openClientWhere, nextActionAt: { not: null } } }),
    db.client.count({ where: { ...openClientWhere, nextActionAt: { gte: todayEnd } } }),
    db.followUpCompletion.count({ where: { client: baseClientWhere } }),
  ]);

  const countByStage = new Map<string, number>();
  for (const group of stageGroups as Array<{ stage: string; _count?: { _all?: number } }>) {
    countByStage.set(group.stage, Number(group._count?._all ?? 0));
  }
  const { stageLabels } = await getGeneral(db as never);
  const stageSnapshot = CLIENT_STAGES.map((stage) => ({
    stage,
    label: clientStageLabel(stage, stageLabels),
    count: countByStage.get(stage) ?? 0,
    href: clientFilterHref({ stage, ownerId: ownerQuery }),
  }));

  const activity = activityRows as Array<{
      id: string;
      action: string;
      entityType: string;
      entityId: string;
      createdAt: Date;
      actor: { name: string } | null;
    }>;
  const clientIds = activity.filter((row) => row.entityType === "Client").map((row) => row.entityId);
  const callIds = activity.filter((row) => row.entityType === "CallLog").map((row) => row.entityId);
  const [visibleClients, visibleCalls] = await Promise.all([
    db.client.findMany({ where: { id: { in: clientIds }, deletedAt: null }, select: { id: true } }),
    db.callLog.findMany({ where: { id: { in: callIds }, deletedAt: null, client: { deletedAt: null } }, select: { id: true } }),
  ]);
  const visibleClientIds = new Set<string>(visibleClients.map((row: { id: string }) => row.id));
  const visibleCallIds = new Set<string>(visibleCalls.map((row: { id: string }) => row.id));
  const recentActivity: HomeActivityItem[] = activity.map((row) => ({
    id: row.id,
    action: row.action,
    entityType: row.entityType,
    entityId: row.entityId,
    actorName: row.actor?.name ?? null,
    createdAt: toIso(row.createdAt) as string,
    href: row.entityType === "Client" && visibleClientIds.has(row.entityId)
      ? `/clients/${row.entityId}`
      : row.entityType === "CallLog" && visibleCallIds.has(row.entityId)
        ? `/calls/${row.entityId}`
        : null,
  }));

  return {
    generatedAt: now.toISOString(),
    timeZone,
    scope,
    counts: {
      followUpsToday: Number(followUpsToday ?? 0),
      overdue: Number(overdue ?? 0),
      openLeads: Number(openLeads ?? 0),
      unreadCallNotes: Number(unreadCallNotes ?? 0),
      needsTeamInput: Number(needsTeamInput ?? 0),
    },
    contactOverview: { total: stageSnapshot.reduce((sum, row) => sum + row.count, 0), attended, uncontacted: stageSnapshot.reduce((sum, row) => sum + row.count, 0) - attended, pending, upcoming, completed },
    links,
    todayItems: (todayRows as Parameters<typeof mapFollowUp>[0][]).map(mapFollowUp),
    overdueItems: (overdueRows as Parameters<typeof mapFollowUp>[0][]).map(mapFollowUp),
    stageSnapshot,
    recentActivity,
  };
}
