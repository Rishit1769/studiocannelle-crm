import { errorResponse } from "@/server/api/router";
import { requireRequestAdmin } from "@/server/permissions";
import { downloadWorkFile } from "@/server/services/work/files";
import { resolveAttachmentStorage } from "@/server/storage";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { prisma } = await requireRequestAdmin(request);
    const { id } = await context.params;
    return await downloadWorkFile(prisma, id, await resolveAttachmentStorage());
  } catch (error) {
    return errorResponse(error);
  }
}
