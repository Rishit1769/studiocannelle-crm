import { DurableObject } from "cloudflare:workers";
import {
  parseRealtimeSessionCredential,
  type RealtimeSessionCredential,
} from "../auth/session";
import {
  createRealtimePrisma,
  verifyRealtimeBinding,
} from "./auth";
import {
  buildCallInvalidationEvent,
  REALTIME_EXPIRES_AT_HEADER,
  REALTIME_SESSION_ID_HEADER,
  REALTIME_TOKEN_HASH_HEADER,
  REALTIME_USER_ID_HEADER,
} from "./protocol";
import type { RealtimeEnv } from "./types";

type HibernatableSocket = WebSocket & {
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
};

/**
 * The stored per-socket attachment contains only the minimized credential:
 * session id, user id, bounded expiry and hashed opaque token. Raw JWTs and
 * raw session tokens are never persisted or logged here.
 */
type SocketAttachment = RealtimeSessionCredential;

function noStoreJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store, max-age=0",
      Pragma: "no-cache",
    },
  });
}

function readAttachment(socket: HibernatableSocket): SocketAttachment | null {
  try {
    return parseRealtimeSessionCredential(socket.deserializeAttachment());
  } catch {
    return null;
  }
}

function readConnectCredential(request: Request): SocketAttachment | null {
  const sessionId = request.headers.get(REALTIME_SESSION_ID_HEADER);
  const userId = request.headers.get(REALTIME_USER_ID_HEADER);
  const expiresAtRaw = request.headers.get(REALTIME_EXPIRES_AT_HEADER);
  const tokenHash = request.headers.get(REALTIME_TOKEN_HASH_HEADER);
  if (!sessionId || !userId || !expiresAtRaw || !tokenHash) return null;
  const expiresAt = Number(expiresAtRaw);
  if (!Number.isFinite(expiresAt) || !Number.isInteger(expiresAt)) return null;
  return parseRealtimeSessionCredential({
    sessionId,
    userId,
    expiresAt,
    tokenHash,
  });
}

function safeClose(socket: WebSocket, code: number, reason: string): void {
  try {
    socket.close(code, reason);
  } catch {
    try {
      socket.close();
    } catch {
      // Socket already closed.
    }
  }
}

/**
 * Single Durable Object coordinating generic call invalidation events over
 * hibernatable WebSockets. The Worker verifies the JWT and MySQL session at
 * connect time and forwards only the minimized credential (never the raw JWT
 * or session token). Every broadcast re-queries the session row by id to
 * re-check identity, hashed-token equality, revocation, stored expiry, the
 * original JWT expiry bound, and active ADMIN membership; failures close the
 * socket and never deliver data.
 */
export class CallRealtimeHub extends DurableObject<RealtimeEnv> {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/connect") {
      return this.handleConnect(request);
    }
    if (url.pathname === "/broadcast" && request.method === "POST") {
      return this.handleBroadcast();
    }
    return noStoreJson({ error: "Not found." }, 404);
  }

  private async handleConnect(request: Request): Promise<Response> {
    const credential = readConnectCredential(request);
    if (!credential) return noStoreJson({ error: "Authentication required." }, 401);

    const prisma = createRealtimePrisma(this.env);
    if (!prisma) return noStoreJson({ error: "Realtime transport unavailable." }, 503);
    let authorized = false;
    try {
      authorized = await verifyRealtimeBinding(prisma, this.env, credential);
    } finally {
      try {
        await prisma.$disconnect();
      } catch {
        // Ignore disconnect cleanup errors.
      }
    }
    if (!authorized) return noStoreJson({ error: "Authentication required." }, 401);

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    const hibernatable = server as HibernatableSocket;
    this.ctx.acceptWebSocket(server);
    hibernatable.serializeAttachment(credential satisfies SocketAttachment);

    return new Response(null, {
      status: 101,
      webSocket: client,
    } as unknown as ResponseInit);
  }

  private async handleBroadcast(): Promise<Response> {
    const sockets = this.ctx.getWebSockets();
    if (sockets.length === 0) return noStoreJson({ ok: true });

    const prisma = createRealtimePrisma(this.env);
    if (!prisma) {
      for (const socket of sockets) safeClose(socket, 1011, "Realtime unavailable");
      return noStoreJson({ error: "Realtime transport unavailable." }, 503);
    }

    const event = buildCallInvalidationEvent();
    try {
      for (const socket of sockets) {
        const hibernatable = socket as HibernatableSocket;
        const attachment = readAttachment(hibernatable);
        if (!attachment) {
          safeClose(socket, 4401, "Unauthorized");
          continue;
        }
        let authorized = false;
        try {
          authorized = await verifyRealtimeBinding(prisma, this.env, attachment);
        } catch {
          authorized = false;
        }
        if (!authorized) {
          safeClose(socket, 4401, "Unauthorized");
          continue;
        }
        try {
          socket.send(event);
        } catch {
          safeClose(socket, 1011, "Delivery failed");
        }
      }
    } finally {
      try {
        await prisma.$disconnect();
      } catch {
        // Ignore disconnect cleanup errors.
      }
    }
    return noStoreJson({ ok: true });
  }

  async webSocketClose(socket: WebSocket, code: number, reason: string): Promise<void> {
    if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) {
      safeClose(socket, code, reason);
    } else {
      try {
        socket.close();
      } catch {
        // Socket already closed.
      }
    }
  }

  async webSocketError(socket: WebSocket): Promise<void> {
    safeClose(socket, 1011, "Socket error");
  }
}
