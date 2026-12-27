import { jsonNoStore, rejectUnsafeMutation } from "@/server/auth/http";
import { requireRequestAdmin } from "@/server/permissions";
import { createSavedViewSchema } from "@/lib/validation/clients";
import {
  createSavedView,
  listSavedViews,
} from "@/server/services/clients/saved-views";
import { handleClientsError, readJsonBody } from "../_http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const result = await listSavedViews(prisma, { userId: session.userId });
    return jsonNoStore(result);
  } catch (error) {
    return handleClientsError(error);
  }
}

export async function POST(request: Request) {
  const rejected = rejectUnsafeMutation(request);
  if (rejected) return rejected;
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const body = await readJsonBody(request);
    const input = createSavedViewSchema.parse(body);
    const result = await createSavedView(prisma, { userId: session.userId }, input);
    return jsonNoStore(result, { status: 201 });
  } catch (error) {
    return handleClientsError(error);
  }
}
