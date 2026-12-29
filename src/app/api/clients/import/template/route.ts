import { buildImportTemplateCsv } from "@/lib/csv";
import { requireRequestAdmin } from "@/server/permissions";
import { handleClientsError } from "../../_http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    await requireRequestAdmin(request);
    return new Response(buildImportTemplateCsv(), {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="clients-import-template.csv"',
        "Cache-Control": "no-store, max-age=0",
        Pragma: "no-cache",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return handleClientsError(error);
  }
}
