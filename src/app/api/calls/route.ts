import { jsonNoStore, rejectUnsafeMutation } from "@/server/auth/http";
import { requireRequestAdmin } from "@/server/permissions";
import { listCallNotes, publishCallNote } from "@/server/services/calls";
import { notifyCallInvalidation } from "@/server/realtime/notify";
import { listCallNotesQuerySchema, publishCallNoteSchema } from "@/lib/validation/calls";
import { handleCallsError, queryParamsToObject, readJsonBody } from "./_http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const url = new URL(request.url);
    const query = listCallNotesQuerySchema.parse(queryParamsToObject(url));
    const result = await listCallNotes(prisma, { userId: session.userId }, query);
    return jsonNoStore(result);
  } catch (error) {
    return handleCallsError(error);
  }
}

export async function POST(request: Request) {
  const rejected = rejectUnsafeMutation(request);
  if (rejected) return rejected;
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const body = await readJsonBody(request);
    const input = publishCallNoteSchema.parse(body);
    const result = await publishCallNote(prisma, { userId: session.userId }, input);
    await notifyCallInvalidation("note.created");
    return jsonNoStore(result, { status: 201 });
  } catch (error) {
    return handleCallsError(error);
  }
}
