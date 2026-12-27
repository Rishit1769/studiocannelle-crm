import { getClientIp, jsonNoStore, rejectUnsafeMutation } from "@/server/auth/http";
import { AuthServiceError, recoverWithToken } from "@/server/auth/service";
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
  const token = typeof record.token === "string" ? record.token : "";
  const password = typeof record.password === "string" ? record.password : "";

  try {
    const prisma = await getPrismaClient();
    await recoverWithToken(prisma, { token, password, ip: getClientIp(request) });
    return jsonNoStore({
      ok: true,
      message: "Your password was reset and existing sessions were signed out.",
    });
  } catch (error) {
    if (error instanceof AuthServiceError) {
      return jsonNoStore({ error: error.message }, { status: error.status });
    }
    return jsonNoStore({ error: "Unable to reset your password right now." }, { status: 500 });
  }
}
