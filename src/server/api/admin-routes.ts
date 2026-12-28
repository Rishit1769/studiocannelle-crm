import * as members from "@/server/services/members";
import { generalSchema, getGeneral, saveGeneral } from "@/server/services/workspace/general";
import type { Routes } from "./router";

export const adminRoutes: Routes = {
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
