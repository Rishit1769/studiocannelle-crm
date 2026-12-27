import { cookies } from "next/headers";
import { getPrismaClient } from "@/server/db";
import { getAuthSecret, sessionCookieName, shouldUseSecureCookie } from "./config";
import { verifySession, type AuthSession } from "./session";

/**
 * Server-component session lookup. Every call re-verifies the JWT expiry,
 * hashed MySQL session row, revocation state and active ADMIN membership.
 */
export async function getServerSession(): Promise<AuthSession | null> {
  const secure = shouldUseSecureCookie();
  const name = sessionCookieName(secure);
  const store = await cookies();
  const token = store.get(name)?.value;
  if (!token) return null;
  try {
    const secret = getAuthSecret();
    const prisma = await getPrismaClient();
    return await verifySession(prisma, { token, secret, salt: name });
  } catch {
    return null;
  }
}
