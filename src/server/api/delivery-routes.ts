import { z } from "zod";
import * as v from "@/lib/validation/work";
import { aiConfig, discardSummary, draftSummary, getSummary, reviewSummary } from "@/server/services/ai/summaries";
import { logGmail } from "@/server/services/integrations/gmail";
import { googleConfig, requireGoogle } from "@/server/services/integrations/oauth";
import * as outreach from "@/server/services/outreach";
import * as projects from "@/server/services/work/projects";
import { addChecklistItem } from "@/server/services/work/tasks";
import type { Routes } from "./router";

const param = (query: URLSearchParams, name: string) => query.get(name)?.slice(0, 191) || undefined;

export const deliveryRoutes: Routes = {
  // Projects
  "GET projects": ({ db, actor, query }) =>
    projects.listProjects(db, {
      clientId: param(query, "clientId"),
      status: v.PROJECT_STATUSES.find((status) => status === query.get("status")),
      ownerId: query.get("mine") === "1" ? actor.userId : undefined,
    }),
  "POST projects": ({ db, actor, body }) => projects.createProject(db, actor, v.projectCreateSchema.parse(body)),
  "GET projects/:": ({ db, params }) => projects.getProject(db, params[0]!),
  "PATCH projects/:": ({ db, actor, params, body }) => projects.updateProject(db, actor, params[0]!, v.projectUpdateSchema.parse(body)),
  "POST projects/:/checklist": ({ db, actor, params, body }) =>
    addChecklistItem(db, actor, { projectId: params[0]! }, v.checklistAddSchema.parse(body).label),
  "POST projects/:/milestones": ({ db, actor, params, body }) =>
    projects.addMilestone(db, actor, params[0]!, v.milestoneCreateSchema.parse(body)),
  "PATCH milestones/:": ({ db, actor, params, body }) =>
    projects.updateMilestone(db, actor, params[0]!, v.milestoneUpdateSchema.parse(body)),
  "DELETE milestones/:": ({ db, actor, params }) => projects.removeMilestone(db, actor, params[0]!),

  // Outreach helpers: nothing here sends a message.
  "GET outreach/:": ({ db, actor, params }) => outreach.getOutreach(db, actor, params[0]!),
  "POST outreach/:/links": ({ db, actor, params, body }) => outreach.addClientLink(db, actor, params[0]!, v.clientLinkSchema.parse(body)),
  "DELETE links/:": ({ db, actor, params }) => outreach.removeClientLink(db, actor, params[0]!),
  "POST outreach/:/gmail": ({ db, actor, params }) => logGmail(db, requireGoogle(googleConfig()), actor, params[0]!),
  "GET email-templates": ({ db }) => outreach.listEmailTemplates(db),
  "POST email-templates": ({ db, actor, body }) => outreach.saveEmailTemplate(db, actor, null, v.emailTemplateSchema.parse(body)),
  "PUT email-templates/:": ({ db, actor, params, body }) => {
    const input = v.emailTemplateSchema.extend({ expectedVersion: z.number().int().min(0) }).parse(body);
    return outreach.saveEmailTemplate(db, actor, params[0]!, input);
  },
  "DELETE email-templates/:": ({ db, actor, params }) => outreach.removeEmailTemplate(db, actor, params[0]!),

  // AI drafts of call notes, always reviewed by a person
  "GET summaries/:": ({ db, params }) => getSummary(db, aiConfig(), params[0]!),
  "POST summaries/:": ({ db, actor, params }) => draftSummary(db, aiConfig(), actor, params[0]!),
  "PUT summaries/:": ({ db, actor, params, body }) =>
    reviewSummary(db, actor, params[0]!, z.strictObject({ body: z.string().trim().min(1).max(5000) }).parse(body).body),
  "DELETE summaries/:": ({ db, actor, params }) => discardSummary(db, actor, params[0]!),
};
