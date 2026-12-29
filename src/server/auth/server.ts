import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getPrismaClient } from "@/server/db";
import { getAuthSecret, sessionCookieName, shouldUseSecureCookie } from "./config";
import { verifySession, type AuthSession } from "./session";

async function lookup(allowPasswordChange: boolean): Promise<AuthSession | null> {
  const secure = shouldUseSecureCookie();
  const name = sessionCookieName(secure);
  const store = await cookies();
  const token = store.get(name)?.value;
  if (!token) return null;
  try {
    const secret = getAuthSecret();
    const prisma = await getPrismaClient();
    return await verifySession(prisma, { token, secret, salt: name, allowPasswordChange });
  } catch {
    return null;
  }
}

/**
 * Server-component session lookup. Every call re-verifies the JWT expiry,
 * hashed MySQL session row, revocation state and active ADMIN membership.
 * A session still on the default password is sent to the change screen.
 */
export async function getServerSession(): Promise<AuthSession | null> {
  const session = await lookup(false);
  if (!session && (await lookup(true))) redirect("/change-password");
  return session;
}

/** For the change-password screen only. */
export const getPasswordChangeSession = () => lookup(true);
