import { sessionCookieName, shouldUseSecureCookie, getAuthSecret } from "@/server/auth/config";
import {
  clearSessionCookie,
  jsonNoStore,
  readSessionCookie,
  rejectUnsafeMutation,
} from "@/server/auth/http";
import { signOut } from "@/server/auth/service";
import { verifySession } from "@/server/auth/session";
import { getPrismaClient } from "@/server/db";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const rejected = rejectUnsafeMutation(request);
  if (rejected) return rejected;

  const failure = jsonNoStore(
    { error: "Unable to sign out right now. Please try again." },
    { status: 500 },
  );
  const token = readSessionCookie(request);
  if (token) {
    try {
      const prisma = await getPrismaClient();
      const secure = shouldUseSecureCookie();
      const session = await verifySession(prisma, {
        token,
        secret: getAuthSecret(),
        salt: sessionCookieName(secure),
        allowPasswordChange: true,
      });
      if (session) {
        await signOut(prisma, { sessionId: session.sessionId, userId: session.userId });
      }
    } catch {
      // The session could not be verified or revoked, so do not clear the
      // cookie or report success; the client may retry.
      return failure;
    }
  }

  const response = jsonNoStore({ ok: true });
  clearSessionCookie(response);
  return response;
}
