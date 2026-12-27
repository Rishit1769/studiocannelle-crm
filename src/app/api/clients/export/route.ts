import { requireRequestAdmin } from "@/server/permissions";
import { exportClientsQuerySchema } from "@/lib/validation/clients";
import { exportClientsCsv } from "@/server/services/clients/export";
import { handleClientsError } from "../_http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const url = new URL(request.url);
    const queryParams: Record<string, string> = {};
    for (const [key, value] of url.searchParams.entries()) {
      queryParams[key] = value;
    }
    const query = exportClientsQuerySchema.parse(queryParams);
    const result = await exportClientsCsv(prisma, { userId: session.userId }, query);
    return new Response(result.csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${result.filename}"`,
        "Cache-Control": "no-store, max-age=0",
        Pragma: "no-cache",
      },
    });
  } catch (error) {
    return handleClientsError(error);
  }
}
