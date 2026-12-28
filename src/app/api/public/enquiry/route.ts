import { getClientIp, jsonNoStore } from "@/server/auth/http";
import { getPrismaClient } from "@/server/db";
import { notifyCallInvalidation } from "@/server/realtime/notify";
import { ClientServiceError } from "@/server/services/clients/errors";
import { allowEnquiry, createEnquiryLead, enquirySchema, sameSecret } from "@/server/services/outreach/enquiry";

export const dynamic = "force-dynamic";

const MAX_BYTES = 16_384;

/**
 * Server-to-server endpoint for the studio website's form handler. The token
 * must stay on that server; it is never placed in browser code.
 */
export async function POST(request: Request) {
  const token = process.env.ENQUIRY_FORM_TOKEN;
  // Indistinguishable from a missing route until deliberately enabled.
  if (!token || token.length < 24) return jsonNoStore({ error: "Not found." }, { status: 404 });
  try {
    const db = await getPrismaClient();
    if (!(await allowEnquiry(db, getClientIp(request)))) {
      return jsonNoStore({ error: "Too many requests." }, { status: 429 });
    }
    const given = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
    if (!(await sameSecret(given, token))) return jsonNoStore({ error: "Unauthorized." }, { status: 401 });

    const text = await request.text();
    if (text.length > MAX_BYTES) return jsonNoStore({ error: "Request too large." }, { status: 413 });
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return jsonNoStore({ error: "Invalid JSON." }, { status: 400 });
    }
    const parsed = enquirySchema.safeParse(body);
    if (!parsed.success) return jsonNoStore({ error: "Validation failed." }, { status: 400 });
    await createEnquiryLead(db, parsed.data);
    await notifyCallInvalidation("work.changed");
    // No client identifiers are returned to the caller.
    return jsonNoStore({ ok: true }, { status: 201 });
  } catch (error) {
    if (error instanceof ClientServiceError || (error instanceof Error && error.name === "ZodError")) {
      return jsonNoStore({ error: "Validation failed." }, { status: 400 });
    }
    console.error(JSON.stringify({ level: "error", at: "enquiry", name: error instanceof Error ? error.name : "unknown" }));
    return jsonNoStore({ error: "Unable to accept the enquiry." }, { status: 500 });
  }
}
