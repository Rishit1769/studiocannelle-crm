import * as v from "@/lib/validation/extras";
import * as portal from "@/server/services/portal";
import * as invoices from "@/server/services/work/invoices";
import { getGeneral } from "@/server/services/workspace/general";
import * as time from "@/server/services/work/time";
import type { Routes } from "./router";

export const extrasRoutes: Routes = {
  "GET projects/:/time": ({ db, params }) => time.listTime(db, params[0]!),
  "POST projects/:/time": ({ db, actor, params, body }) => time.logTime(db, actor, params[0]!, v.timeEntrySchema.parse(body)),
  "DELETE time/:": ({ db, actor, params }) => time.removeTime(db, actor, params[0]!),

  "GET invoices": ({ db, query }) => invoices.listInvoices(db, { clientId: query.get("clientId")?.slice(0, 191) || undefined }),
  "POST invoices": ({ db, actor, body }) => invoices.createInvoice(db, actor, v.invoiceCreateSchema.parse(body)),
  "GET invoices/:": ({ db, params }) => invoices.getInvoice(db, params[0]!),
  "GET invoices/:/pdf": async ({ db, params }) => {
    const invoice = await invoices.getInvoice(db, params[0]!);
    const { studioName } = await getGeneral(db);
    const pdf = invoices.renderInvoicePdf(invoice, studioName);
    return new Response(pdf as unknown as BodyInit, {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="invoice-${invoice.number.replace(/[^A-Za-z0-9._-]/g, "_")}.pdf"`,
        "Cache-Control": "no-store, max-age=0",
      },
    });
  },
  "POST invoices/:/email": async ({ db, actor, params, body }) => {
    const { studioName } = await getGeneral(db);
    return invoices.sendInvoiceEmail(db, actor, params[0]!, v.invoiceEmailSchema.parse(body), studioName);
  },
  "PATCH invoices/:": ({ db, actor, params, body }) => invoices.updateInvoice(db, actor, params[0]!, v.invoiceUpdateSchema.parse(body)),

  "GET projects/:/portal": ({ db, params }) => portal.listPortalLinks(db, params[0]!),
  "POST projects/:/portal": ({ db, actor, params, body }) =>
    portal.createPortalLink(db, actor, params[0]!, v.portalLinkSchema.parse(body)),
  "DELETE portal/:": ({ db, actor, params }) => portal.revokePortalLink(db, actor, params[0]!),
};
