import { createHash } from "node:crypto";
import { WorkError, type Actor, type WorkDb } from "./common";

export type VapidConfig = {
  publicKey: string;
  privateKey: string;
  subject: string;
};

/** Server-side Web Push stays disabled until all three values are configured. */
export function webPushConfig(env: Record<string, string | undefined> = process.env): VapidConfig | null {
  const publicKey = env.WEB_PUSH_VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.WEB_PUSH_VAPID_PRIVATE_KEY?.trim();
  const subject = env.WEB_PUSH_SUBJECT?.trim();
  if (!publicKey || !privateKey || !subject) return null;
  return { publicKey, privateKey, subject };
}

export type PushSubscriptionInput = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  expirationTime?: number | null;
  userAgent?: string | null;
};

export const PUSH_SUBSCRIPTION_LIMIT = 10;

export function hashPushEndpoint(endpoint: string): string {
  return createHash("sha256").update(endpoint).digest("hex");
}

export async function subscribePush(db: WorkDb, actor: Actor, input: PushSubscriptionInput) {
  const endpoint = input.endpoint.trim();
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new WorkError(400, "INVALID_SUBSCRIPTION", "Invalid push subscription endpoint.");
  }
  if (url.protocol !== "https:" || endpoint.length > 4096) throw new WorkError(400, "INVALID_SUBSCRIPTION", "Invalid push subscription endpoint.");
  const p256dh = input.keys.p256dh.trim();
  const auth = input.keys.auth.trim();
  if (!p256dh || p256dh.length > 255 || !auth || auth.length > 255) throw new WorkError(400, "INVALID_SUBSCRIPTION", "Invalid push subscription keys.");
  const endpointHash = hashPushEndpoint(endpoint);
  const expirationTime = input.expirationTime && Number.isFinite(input.expirationTime) ? new Date(input.expirationTime) : null;
  const userAgent = input.userAgent ? input.userAgent.slice(0, 300) : null;
  const subscription = await db.pushSubscription.upsert({
    where: { endpointHash },
    create: { userId: actor.userId, endpointHash, endpoint, p256dh, auth, expirationTime, userAgent },
    update: { userId: actor.userId, endpoint, p256dh, auth, expirationTime, userAgent },
  });
  // Keep only the most recent devices per member.
  const old = await db.pushSubscription.findMany({
    where: { userId: actor.userId },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    skip: PUSH_SUBSCRIPTION_LIMIT,
    select: { id: true },
  });
  if (old.length) await db.pushSubscription.deleteMany({ where: { id: { in: old.map((row: { id: string }) => row.id) } } });
  return { subscribed: true, id: subscription.id };
}

export async function unsubscribePush(db: WorkDb, actor: Actor, endpoint?: string | null) {
  const where = {
    userId: actor.userId,
    ...(endpoint ? { endpointHash: hashPushEndpoint(endpoint.trim()) } : {}),
  };
  const result = await db.pushSubscription.deleteMany({ where });
  return { removed: result.count };
}

export async function countPushSubscriptions(db: WorkDb, actor: Actor) {
  return db.pushSubscription.count({ where: { userId: actor.userId } });
}
