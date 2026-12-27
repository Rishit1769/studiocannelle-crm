import { jsonNoStore, rejectUnsafeMutation } from "@/server/auth/http";
import { requireRequestAdmin } from "@/server/permissions";
import { discardCallDraft, getCallDraft, upsertCallDraft } from "@/server/services/calls";
import {
  discardCallDraftSchema,
  getCallDraftQuerySchema,
  upsertCallDraftSchema,
} from "@/lib/validation/calls";
import { handleCallsError, queryParamsToObject, readJsonBody } from "../_http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const url = new URL(request.url);
    const query = getCallDraftQuerySchema.parse(queryParamsToObject(url));
    const result = await getCallDraft(prisma, { userId: session.userId }, query.clientId);
    return jsonNoStore(result);
  } catch (error) {
    return handleCallsError(error);
  }
}

export async function PUT(request: Request) {
  const rejected = rejectUnsafeMutation(request);
  if (rejected) return rejected;
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const body = await readJsonBody(request);
    const input = upsertCallDraftSchema.parse(body);
    const result = await upsertCallDraft(prisma, { userId: session.userId }, input);
    return jsonNoStore(result);
  } catch (error) {
    return handleCallsError(error);
  }
}

export async function DELETE(request: Request) {
  const rejected = rejectUnsafeMutation(request);
  if (rejected) return rejected;
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const body = await readJsonBody(request);
    const input = discardCallDraftSchema.parse(body);
    const result = await discardCallDraft(prisma, { userId: session.userId }, input);
    return jsonNoStore(result);
  } catch (error) {
    return handleCallsError(error);
  }
}
