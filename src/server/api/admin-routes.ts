import * as members from "@/server/services/members";
import * as system from "@/server/services/work/system";
import { generalSchema, getGeneral, saveGeneral } from "@/server/services/workspace/general";
import type { Routes } from "./router";

export const adminRoutes: Routes = {
  "GET activity": ({ db, actor, query }) =>
    system.listActivity(db, actor, {
      entityType: query.get("entityType")?.slice(0, 64) || undefined,
      actorId: query.get("actorId")?.slice(0, 191) || undefined,
      page: Number.parseInt(query.get("page") ?? "1", 10) || 1,
    }),
  "GET jobs": ({ db, actor }) => system.listFailedJobs(db, actor),
  "POST jobs/:/retry": ({ db, actor, params }) => system.retryJob(db, actor, params[0]!),
  "GET general": ({ db }) => getGeneral(db),
  "PUT general": ({ db, actor, body }) => saveGeneral(db, actor, generalSchema.parse(body)),
  "GET members": ({ db }) => members.listMembers(db),
  "POST members": ({ db, actor, body }) => members.createMember(db, actor, members.addMemberSchema.parse(body)),
  ...Object.fromEntries(
    members.MEMBER_ACTIONS.map((action) => [
      `POST members/:/${action}`,
      ({ db, actor, params, body }: Parameters<Routes[string]>[0]) =>
        members.actOnMember(db, actor, params[0]!, action, members.memberActionSchema.parse(body).password),
    ]),
  ),
};
