import { getSessionFromRequest, jsonNoStore, rejectUnsafeMutation } from "@/server/auth/http";
import { AuthServiceError, changeDefaultPassword } from "@/server/auth/service";
import { getPrismaClient } from "@/server/db";

export const dynamic = "force-dynamic";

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
  const password = typeof record.password === "string" ? record.password : "";

  try {
    const prisma = await getPrismaClient();
    const session = await getSessionFromRequest(request, prisma, { allowPasswordChange: true });
    if (!session) return jsonNoStore({ error: "Authentication required." }, { status: 401 });
    await changeDefaultPassword(prisma, {
      userId: session.userId,
      sessionId: session.sessionId,
      password,
    });
    return jsonNoStore({ ok: true });
  } catch (error) {
    if (error instanceof AuthServiceError) {
      return jsonNoStore({ error: error.message }, { status: error.status });
    }
    return jsonNoStore({ error: "Unable to change your password right now." }, { status: 500 });
  }
}
