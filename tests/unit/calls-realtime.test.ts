import { describe, expect, it } from "vitest";
import {
  hashAuthToken,
  generateOpaqueToken,
} from "@/server/auth/tokens";
import {
  issueSessionJwt,
  parseRealtimeSessionCredential,
  verifyRealtimeCredential,
  verifyRealtimeSessionBinding,
} from "@/server/auth/session";
import {
  buildCallInvalidationEvent,
  CALL_INVALIDATION_EVENT,
  isRealtimeUpgradeRequest,
  parseCallInvalidationEvent,
  readRealtimeSessionCookie,
} from "@/server/realtime/protocol";

describe("call realtime protocol", () => {
  it("emits only a generic invalidation event with no record data or secrets", () => {
    const raw = buildCallInvalidationEvent();
    expect(raw).toBe(JSON.stringify(CALL_INVALIDATION_EVENT));
    expect(JSON.parse(raw)).toEqual({ type: "invalidate", scope: "calls" });
    expect(Object.keys(JSON.parse(raw) as object).sort()).toEqual(["scope", "type"]);
  });

  it("rejects events carrying extra fields or other scopes", () => {
    expect(parseCallInvalidationEvent('{"type":"invalidate","scope":"calls"}')).toEqual({
      type: "invalidate",
      scope: "calls",
    });
    expect(parseCallInvalidationEvent('{"type":"invalidate","scope":"clients"}')).toBeNull();
    expect(
      parseCallInvalidationEvent(
        '{"type":"invalidate","scope":"calls","discussion":"private note"}',
      ),
    ).toBeNull();
    expect(parseCallInvalidationEvent("not-json")).toBeNull();
    expect(parseCallInvalidationEvent("[]")).toBeNull();
  });

  it("requires a GET WebSocket upgrade request", () => {
    expect(
      isRealtimeUpgradeRequest(
        new Request("https://crm.test/api/realtime", {
          headers: { Upgrade: "WebSocket" },
        }),
      ),
    ).toBe(true);
    expect(isRealtimeUpgradeRequest(new Request("https://crm.test/api/realtime"))).toBe(false);
    expect(
      isRealtimeUpgradeRequest(
        new Request("https://crm.test/api/realtime", {
          method: "POST",
          headers: { Upgrade: "websocket" },
        }),
      ),
    ).toBe(false);
  });

  it("reads either session cookie and preserves its name as the JWT salt", () => {
    expect(
      readRealtimeSessionCookie(
        new Request("https://crm.test/api/realtime", {
          headers: { cookie: "other=1; authjs.session-token=local-token" },
        }),
      ),
    ).toEqual({ token: "local-token", salt: "authjs.session-token" });
    expect(
      readRealtimeSessionCookie(
        new Request("https://crm.test/api/realtime", {
          headers: {
            cookie: "authjs.session-token=old; __Secure-authjs.session-token=secure%2Btoken",
          },
        }),
      ),
    ).toEqual({
      token: "secure+token",
      salt: "__Secure-authjs.session-token",
    });
    expect(
      readRealtimeSessionCookie(
        new Request("https://crm.test/api/realtime", {
          headers: { cookie: "authjs.session-token=; other=value" },
        }),
      ),
    ).toBeNull();
    expect(readRealtimeSessionCookie(new Request("https://crm.test/api/realtime"))).toBeNull();
  });
});

type FakeSessionRow = {
  id: string;
  userId: string;
  tokenHash: string;
  revokedAt: Date | null;
  expiresAt: Date;
  user: {
    id: string;
    email: string;
    name: string;
    state: string;
    role: string;
  };
};

function makeSessionDb(row: FakeSessionRow) {
  const lookups: Array<Record<string, unknown>> = [];
  const db = {
    session: {
      findUnique: async (args: { where?: Record<string, unknown>; include?: unknown }) => {
        lookups.push(args.where ?? {});
        if (args.where?.id !== undefined) {
          return args.where.id === row.id ? row : null;
        }
        if (args.where?.tokenHash !== undefined) {
          return args.where.tokenHash === row.tokenHash ? row : null;
        }
        return null;
      },
    },
  };
  return { db, lookups };
}

const TEST_SECRET = "test-only-realtime-secret-0123456789abcdef0123456789abcdef";
const TEST_SALT = "authjs.session-token";

async function makeCredentialFixture(options: {
  now: Date;
  jwtTtlMs: number;
  sessionTtlMs: number;
}) {
  const sessionToken = generateOpaqueToken();
  const tokenHash = await hashAuthToken(sessionToken);
  const row: FakeSessionRow = {
    id: "session-1",
    userId: "user-1",
    tokenHash,
    revokedAt: null,
    expiresAt: new Date(options.now.getTime() + options.sessionTtlMs),
    user: {
      id: "user-1",
      email: "synthetic@example.test",
      name: "Synthetic Admin",
      state: "ACTIVE",
      role: "ADMIN",
    },
  };
  const token = await issueSessionJwt({
    userId: row.userId,
    sessionId: row.id,
    sessionToken,
    secret: TEST_SECRET,
    salt: TEST_SALT,
    ttlMs: options.jwtTtlMs,
  });
  const { db, lookups } = makeSessionDb(row);
  return { row, token, sessionToken, tokenHash, db, lookups };
}

describe("realtime credential minimization", () => {
  it("returns only minimized non-bearer fields and bounds expiry by the JWT exp", async () => {
    const now = new Date();
    const fixture = await makeCredentialFixture({
      now,
      jwtTtlMs: 60_000,
      sessionTtlMs: 8 * 60 * 60 * 1000,
    });
    const credential = await verifyRealtimeCredential(fixture.db, {
      token: fixture.token,
      secret: TEST_SECRET,
      salt: TEST_SALT,
      now,
    });
    expect(credential).not.toBeNull();
    expect(Object.keys(credential!).sort()).toEqual([
      "expiresAt",
      "sessionId",
      "tokenHash",
      "userId",
    ]);
    expect(credential!.sessionId).toBe("session-1");
    expect(credential!.userId).toBe("user-1");
    expect(credential!.tokenHash).toBe(fixture.tokenHash);
    expect(credential!.expiresAt).toBeGreaterThan(now.getTime() + 55_000);
    expect(credential!.expiresAt).toBeLessThanOrEqual(now.getTime() + 60_000);
    const serialized = JSON.stringify(credential);
    expect(serialized).not.toContain(fixture.token);
    expect(serialized).not.toContain(fixture.sessionToken);
    expect(serialized).not.toContain("eyJ");
    expect(credential!.tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("bounds expiry by the stored DB session expiry when earlier than the JWT", async () => {
    const now = new Date();
    const fixture = await makeCredentialFixture({
      now,
      jwtTtlMs: 8 * 60 * 60 * 1000,
      sessionTtlMs: 120_000,
    });
    const credential = await verifyRealtimeCredential(fixture.db, {
      token: fixture.token,
      secret: TEST_SECRET,
      salt: TEST_SALT,
      now,
    });
    expect(credential?.expiresAt).toBe(now.getTime() + 120_000);
  });

  it("re-verifies broadcasts by session id and fails closed on each security change", async () => {
    const now = new Date();
    const fixture = await makeCredentialFixture({
      now,
      jwtTtlMs: 8 * 60 * 60 * 1000,
      sessionTtlMs: 8 * 60 * 60 * 1000,
    });
    const credential = await verifyRealtimeCredential(fixture.db, {
      token: fixture.token,
      secret: TEST_SECRET,
      salt: TEST_SALT,
      now,
    });
    expect(credential).not.toBeNull();
    fixture.lookups.length = 0;
    await expect(verifyRealtimeSessionBinding(fixture.db, credential, { now })).resolves.toBe(
      true,
    );
    expect(fixture.lookups).toEqual([{ id: "session-1" }]);

    await expect(
      verifyRealtimeSessionBinding(fixture.db, { ...credential!, sessionId: "other" }, { now }),
    ).resolves.toBe(false);
    await expect(
      verifyRealtimeSessionBinding(fixture.db, { ...credential!, tokenHash: "0".repeat(64) }, { now }),
    ).resolves.toBe(false);
    await expect(
      verifyRealtimeSessionBinding(fixture.db, credential, {
        now: new Date(credential!.expiresAt),
      }),
    ).resolves.toBe(false);

    const original = fixture.row;
    try {
      const mutated = { ...original, revokedAt: new Date(now.getTime() - 1) };
      expect(await verifyRealtimeSessionBinding(makeSessionDb(mutated).db, credential, { now })).toBe(
        false,
      );
      const expired = {
        ...original,
        expiresAt: new Date(now.getTime() - 1),
      };
      expect(await verifyRealtimeSessionBinding(makeSessionDb(expired).db, credential, { now })).toBe(
        false,
      );
      const inactive = {
        ...original,
        user: { ...original.user, state: "INACTIVE" },
      };
      expect(
        await verifyRealtimeSessionBinding(makeSessionDb(inactive).db, credential, { now }),
      ).toBe(false);
      const wrongRole = {
        ...original,
        user: { ...original.user, role: "MEMBER" },
      };
      expect(
        await verifyRealtimeSessionBinding(makeSessionDb(wrongRole).db, credential, { now }),
      ).toBe(false);
      const wrongUser = { ...original, userId: "user-2" };
      expect(
        await verifyRealtimeSessionBinding(makeSessionDb(wrongUser).db, credential, { now }),
      ).toBe(false);
    } finally {
      fixture.row.revokedAt = original.revokedAt;
      fixture.row.expiresAt = original.expiresAt;
      fixture.row.user = original.user;
    }

    const throwingDb = {
      session: {
        findUnique: async () => {
          throw new Error("db unavailable");
        },
      },
    };
    expect(await verifyRealtimeSessionBinding(throwingDb, credential, { now })).toBe(false);
  });

  it("rejects raw token shaped or malformed attachment data", () => {
    const valid = {
      sessionId: "session-1",
      userId: "user-1",
      expiresAt: 1_800_000_000_000,
      tokenHash: "a".repeat(64),
    };
    expect(parseRealtimeSessionCredential({ ...valid, token: "eyJ.raw.jwt", salt: "x" })).toEqual(
      valid,
    );
    expect(parseRealtimeSessionCredential(valid)).toEqual(valid);
    expect(parseRealtimeSessionCredential("eyJ.raw.jwt")).toBeNull();
    expect(parseRealtimeSessionCredential({ ...valid, tokenHash: "raw-session-token" })).toBeNull();
    expect(parseRealtimeSessionCredential({ ...valid, expiresAt: "1800000000000" })).toBeNull();
    expect(parseRealtimeSessionCredential({ sessionId: "s", userId: "u", expiresAt: 1 })).toBeNull();
  });
});
