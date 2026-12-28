import { getAuthSecret, sessionCookieName, shouldUseSecureCookie } from "@/server/auth/config";
import {
  getClientIp,
  jsonNoStore,
  rejectUnsafeMutation,
  setSessionCookie,
} from "@/server/auth/http";
import { SESSION_TTL_MS } from "@/server/auth/constants";
import { AuthServiceError, signIn } from "@/server/auth/service";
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
  const email = typeof record.email === "string" ? record.email : "";
  const password = typeof record.password === "string" ? record.password : "";

  try {
    const prisma = await getPrismaClient();
    const secure = shouldUseSecureCookie();
    const result = await signIn(prisma, {
      email,
      password,
      ip: getClientIp(request),
      secret: getAuthSecret(),
      salt: sessionCookieName(secure),
    });
    const response = jsonNoStore({
      ok: true,
      user: {
        name: result.user.name,
        email: result.user.email,
        mustChangePassword: result.user.mustChangePassword,
      },
    });
    setSessionCookie(response, result.token, Math.floor(SESSION_TTL_MS / 1000));
    return response;
  } catch (error) {
    if (error instanceof AuthServiceError) {
      return jsonNoStore({ error: error.message }, { status: error.status });
    }
    return jsonNoStore({ error: "Unable to sign in right now." }, { status: 500 });
  }
}
