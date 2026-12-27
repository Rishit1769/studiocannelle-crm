import { jsonNoStore, rejectUnsafeMutation } from "@/server/auth/http";
import { requireRequestAdmin } from "@/server/permissions";
import { permanentlyDeleteRecord } from "@/server/services/trash";
import { permanentDeleteSchema } from "@/lib/validation/trash";
import { handleTrashError, readJsonBody } from "../_http";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const rejected = rejectUnsafeMutation(request);
  if (rejected) return rejected;
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const body = await readJsonBody(request);
    const input = permanentDeleteSchema.parse(body);
    const result = await permanentlyDeleteRecord(
      prisma,
      { userId: session.userId },
      input,
    );
    return jsonNoStore(result);
  } catch (error) {
    return handleTrashError(error);
  }
}
