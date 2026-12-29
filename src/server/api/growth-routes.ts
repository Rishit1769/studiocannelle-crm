import { z } from "zod";
import * as v from "@/lib/validation/work";
import { listSyncConflicts, resolveSyncConflict, syncCalendar } from "@/server/services/integrations/calendar";
import { syncTasks } from "@/server/services/integrations/google-tasks";
import { disconnect, googleConfig, PROVIDERS, requireGoogle } from "@/server/services/integrations/oauth";
import { exportCsv } from "@/server/services/work/exports";
import * as proposals from "@/server/services/work/proposals";
import { getReport, reportCsv } from "@/server/services/work/reports";
import type { RouteContext, Routes } from "./router";

export function csvResponse(name: string, body: string): Response {
  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}.csv"`,
      "Cache-Control": "no-store, max-age=0",
    },
  });
}

const reportFilters = ({ query }: RouteContext) => {
  const date = (name: string) => {
    const value = query.get(name);
    return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;
  };
  return { from: date("from"), to: date("to"), memberId: query.get("memberId")?.slice(0, 191) || undefined };
};

export const growthRoutes: Routes = {
  "GET reports": (c) => getReport(c.db, c.actor, reportFilters(c)),
  "GET reports/export": async (c) => csvResponse("studio-report", reportCsv(await getReport(c.db, c.actor, reportFilters(c)))),
  "GET exports/:": async ({ db, actor, params }) => csvResponse(`studio-${params[0]}`, await exportCsv(db, actor, params[0]!)),

  "GET proposals": ({ db, actor, query }) => proposals.listProposals(db, actor, query.get("clientId") || undefined),
  "POST proposals": ({ db, actor, body }) => proposals.createProposal(db, actor, v.proposalCreateSchema.parse(body)),
  "PATCH proposals/:": ({ db, actor, params, body }) =>
    proposals.updateProposal(db, actor, params[0]!, v.proposalUpdateSchema.parse(body)),

  "GET templates": async ({ db }) => ({ items: await proposals.listTemplates(db) }),
  "POST templates": ({ db, actor, body }) => proposals.saveTemplate(db, actor, null, v.templateSchema.parse(body)),
  "PUT templates/:": ({ db, actor, params, body }) => proposals.saveTemplate(db, actor, params[0]!, v.templateSchema.parse(body)),
  "DELETE templates/:": ({ db, actor, params }) => proposals.removeTemplate(db, actor, params[0]!),

  "GET integrations": async ({ db, actor }) => {
    const connections = await db.integrationConnection.findMany({ where: { userId: actor.userId }, select: { provider: true, createdAt: true } });
    return {
      configured: Boolean(googleConfig()),
      providers: Object.entries(PROVIDERS).map(([id, info]) => ({
        id,
        ...info,
        connectedAt: connections.find((c: { provider: string }) => c.provider === id)?.createdAt ?? null,
      })),
      conflicts: await listSyncConflicts(db, actor),
    };
  },
  "DELETE integrations/:": ({ db, actor, params }) =>
    disconnect(db, googleConfig(), actor, z.enum(["calendar", "tasks", "gmail"]).parse(params[0])),
  "POST integrations/calendar/sync": ({ db, actor }) => syncCalendar(db, requireGoogle(googleConfig()), actor),
  "POST integrations/tasks/sync": ({ db, actor }) => syncTasks(db, requireGoogle(googleConfig()), actor),
  "POST integrations/calendar/conflicts/:": ({ db, actor, params, body }) =>
    resolveSyncConflict(db, requireGoogle(googleConfig()), actor, params[0]!, z.strictObject({ keep: z.enum(["crm", "google"]) }).parse(body).keep),
};
