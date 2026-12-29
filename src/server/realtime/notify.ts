import { getRuntimeCloudflareContext } from "@/server/cloudflare-context";
import type { RealtimeEnv } from "./types";

export type CallInvalidationReason =
  | "note.created"
  | "comment.created"
  | "read.changed"
  | "trash.changed"
  | "work.changed";

/**
 * Best-effort post-commit invalidation to connected clients. MySQL remains the
 * source of truth: notification failures never fail the committed mutation,
 * and clients still recover through polling, focus/visibility refresh and
 * reconnect/refetch. Outside a Cloudflare Worker context this is a no-op.
 */
export async function notifyCallInvalidation(
  reason: CallInvalidationReason,
): Promise<boolean> {
  try {
    const context = await getRuntimeCloudflareContext();
    if (!context) return false;
    const env = context.env as RealtimeEnv;
    const namespace = env.CALL_REALTIME;
    if (!namespace) return false;
    const stub = namespace.get(namespace.idFromName("calls"));
    const response = await stub.fetch(
      new Request("https://call-realtime.internal/broadcast", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason }),
      }),
    );
    return response.ok;
  } catch {
    return false;
  }
}

export async function notifyTrashInvalidation(entityType: string): Promise<boolean> {
  if (entityType !== "CallLog" && entityType !== "Comment" && entityType !== "Client") {
    return false;
  }
  return notifyCallInvalidation("trash.changed");
}
