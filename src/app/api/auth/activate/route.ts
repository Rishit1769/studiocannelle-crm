import { getClientIp, jsonNoStore, rejectUnsafeMutation } from "@/server/auth/http";
import { AuthServiceError, activateWithInvite } from "@/server/auth/service";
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
    await activateWithInvite(prisma, { token, password, ip: getClientIp(request) });
    return jsonNoStore({ ok: true, message: "Your account is active. You can sign in now." });
  } catch (error) {
    if (error instanceof AuthServiceError) {
      return jsonNoStore({ error: error.message }, { status: error.status });
    }
    return jsonNoStore({ error: "Unable to activate this account right now." }, { status: 500 });
  }
}
