import { getClientIp, jsonNoStore, rejectUnsafeMutation } from "@/server/auth/http";
import { AuthServiceError, requestRecovery } from "@/server/auth/service";
import { getPrismaClient } from "@/server/db";

export const dynamic = "force-dynamic";

/**
 * Generic recovery-request acknowledgement. This endpoint never mints or
 * returns a recovery link and never sends email; links are issued offline by
 * a controlled administrator command after identity verification.
 */
export async function POST(request: Request) {
  const rejected = rejectUnsafeMutation(request);
  if (rejected) return rejected;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonNoStore({ error: "Invalid request." }, { status: 400 });
  }
  const record = (body ?? {}) as Record<string, unknown>;
  const email = typeof record.email === "string" ? record.email : "";

  try {
    const prisma = await getPrismaClient();
    const result = await requestRecovery(prisma, { email, ip: getClientIp(request) });
    return jsonNoStore({ ok: true, message: result.message });
  } catch (error) {
    if (error instanceof AuthServiceError) {
      return jsonNoStore({ error: error.message }, { status: error.status });
    }
    return jsonNoStore(
      {
        error:
          "If that address belongs to an active account, contact your studio administrator directly to request an offline recovery link. No email is sent and requests are not followed up automatically.",
      },
      { status: 200 },
    );
  }
}
