import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createNodePrismaClient, type NodePrismaClient } from "@/server/db/node-client";
import { ALLOWED_ADMIN_IDENTITIES } from "@/server/auth/constants";
import {
  bootstrapAdmins,
  issueInviteToken,
} from "@/server/auth/service";
import { generateOpaqueToken, hashAuthToken } from "@/server/auth/tokens";
import { hashPassword } from "@/server/auth/password";
import { sessionCookieName, shouldUseSecureCookie } from "@/server/auth/config";
import { getTestDatabaseUrl, runTestMigrations } from "./helpers/test-db";
import { POST as changePasswordRoute } from "@/app/api/auth/change-password/route";
import { POST as activateRoute } from "@/app/api/auth/activate/route";
import { POST as signInRoute } from "@/app/api/auth/sign-in/route";
import { GET as clientsListRoute, POST as clientsCreateRoute } from "@/app/api/clients/route";
import { GET as clientDetailRoute, PATCH as clientPatchRoute } from "@/app/api/clients/[id]/route";

vi.mock("@/server/db", () => ({
  getPrismaClient: async () =>
    (globalThis as { __phase1AcceptancePrisma?: unknown }).__phase1AcceptancePrisma,
  resolveRuntimeDatabaseUrl: async () => "",
  createPrismaClient: () => {
    throw new Error("Runtime Prisma client is not used in integration tests.");
  },
}));

const TEST_SECRET = "test-only-phase1-acceptance-secret-0123456789abcdef0123456789";
const FIXED_ORIGIN = "http://localhost:3000";
const FRESH_DB_PATTERN = /^studiocanelle_p1acc_[0-9a-f]{8}_test$/;

type BaseConnection = {
  host: string;
  port: string;
  user: string;
  password: string;
};

type FreshTestDatabase = {
  name: string;
  url: string;
  base: BaseConnection;
};

let freshDb: FreshTestDatabase;
let freshDbCreated = false;
let prisma: NodePrismaClient;

function parseBaseConnection(rawTestDatabaseUrl: string): BaseConnection {
  const url = new URL(rawTestDatabaseUrl.replace(/^mysql:\/\//i, "mariadb://"));
  return {
    host: url.hostname,
    port: url.port || "3306",
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
  };
}

function mysqlArgs(base: BaseConnection, extra: string[] = []): string[] {
  return [
    "--protocol=TCP",
    "-h",
    base.host,
    "-P",
    base.port,
    "-u",
    base.user,
    "--default-character-set=utf8mb4",
    ...extra,
  ];
}

function mysqlEnv(base: BaseConnection): NodeJS.ProcessEnv & { MYSQL_PWD?: string } {
  const env: NodeJS.ProcessEnv & { MYSQL_PWD?: string } = {
    ...process.env,
    WRANGLER_SEND_METRICS: "false",
  };
  if (base.password) env.MYSQL_PWD = base.password;
  else delete env.MYSQL_PWD;
  return env;
}

function assertFreshIsolatedName(name: string, runId: string): void {
  if (!FRESH_DB_PATTERN.test(name) || !name.includes(`_${runId}_`)) {
    throw new Error(`Refusing unguarded fresh test database name: ${name}`);
  }
  if (/prod/i.test(name)) throw new Error("Refusing production-looking database name.");
}

function mysqlRun(
  base: BaseConnection,
  sql: string,
  options: { database?: string; input?: string; label: string },
): string {
  const result = spawnSync(
    "mysql",
    mysqlArgs(base, ["-N", "-B", "--raw", "-e", sql, ...(options.database ? [options.database] : [])]),
    {
      env: mysqlEnv(base),
      input: options.input,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (result.error) throw new Error(`${options.label} failed to start: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`${options.label} failed (exit ${String(result.status)}): ${(result.stderr ?? "").slice(-2000)}`);
  }
  return result.stdout ?? "";
}

function databaseExists(base: BaseConnection, name: string): boolean {
  const output = mysqlRun(
    base,
    `SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME='${name}';`,
    { label: "fresh test database existence check" },
  ).trim();
  return Number.parseInt(output, 10) > 0;
}

function createFreshTestDatabase(): FreshTestDatabase {
  const guardedBase = getTestDatabaseUrl();
  const base = parseBaseConnection(guardedBase);
  const runId = randomUUID().replace(/-/g, "").slice(0, 8);
  const name = `studiocanelle_p1acc_${runId}_test`;
  assertFreshIsolatedName(name, runId);
  if (!/^[A-Za-z0-9_]+_test$/.test(name) || /prod/i.test(name)) {
    throw new Error(`Refusing unguarded fresh test database name: ${name}`);
  }
  if (databaseExists(base, name)) {
    throw new Error(`Fresh isolated test database already exists: ${name}`);
  }
  mysqlRun(
    base,
    `CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`,
    { label: "fresh test database create" },
  );
  freshDbCreated = true;
  const url = new URL(guardedBase.replace(/^mysql:\/\//i, "mariadb://"));
  url.pathname = `/${name}`;
  url.search = "";
  url.hash = "";
  url.protocol = "mariadb:";
  return {
    name,
    url: url.toString().replace(/^mariadb:\/\//i, "mysql://"),
    base,
  };
}

function dropFreshTestDatabase(): void {
  if (!freshDb || !freshDbCreated) return;
  const runId = freshDb.name.match(/^studiocanelle_p1acc_([0-9a-f]{8})_test$/)?.[1] ?? "";
  assertFreshIsolatedName(freshDb.name, runId);
  if (!databaseExists(freshDb.base, freshDb.name)) {
    freshDbCreated = false;
    return;
  }
  mysqlRun(
    freshDb.base,
    `DROP DATABASE \`${freshDb.name}\`;`,
    { label: "fresh test database drop" },
  );
  freshDbCreated = false;
}

beforeAll(() => {
  process.env.AUTH_SECRET = TEST_SECRET;
  freshDb = createFreshTestDatabase();
  runTestMigrations(freshDb.url);
  prisma = createNodePrismaClient(freshDb.url);
  (globalThis as { __phase1AcceptancePrisma?: unknown }).__phase1AcceptancePrisma = prisma;
});

afterAll(async () => {
  if (prisma) await prisma.$disconnect();
  dropFreshTestDatabase();
});

function jsonRequest(
  path: string,
  options: {
    method?: string;
    cookie?: string;
    body?: unknown;
    ip?: string;
    origin?: string;
  } = {},
) {
  const method = options.method ?? "GET";
  const headers: Record<string, string> = {};
  if (method !== "GET") {
    headers.origin = options.origin ?? FIXED_ORIGIN;
    headers["content-type"] = "application/json";
  }
  if (options.cookie) headers.cookie = options.cookie;
  if (options.ip) headers["x-forwarded-for"] = options.ip;
  return new Request(`${FIXED_ORIGIN}${path}`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
}

function apiContext(id: string) {
  return { params: Promise.resolve({ id }) };
}

function uniqueEmail(label: string): string {
  return `phase1-${label}-${randomUUID()}@example.test`;
}

function uniqueIp(label: string): string {
  return `phase1-ip-${label}-${randomUUID()}`;
}

async function signInViaApi(email: string, password: string, ip: string) {
  const response = await signInRoute(
    jsonRequest("/api/auth/sign-in", {
      method: "POST",
      body: { email, password },
      ip,
    }),
  );
  const cookieName = sessionCookieName(shouldUseSecureCookie());
  const cookieValue = response.cookies.get(cookieName)?.value;
  return {
    response,
    cookieName,
    cookieValue,
    cookie: cookieValue ? `${cookieName}=${cookieValue}` : null,
  };
}

describe("Phase 1 acceptance — four equal pinned admins on an isolated fresh database", () => {
  it("activates all four pinned registry identities with unique synthetic credentials, shares one lead across all four via authenticated APIs, and denies unknown/inactive/expired access", async () => {
    // This test runs only against the fresh database created in beforeAll; it
    // is dropped in afterAll. No real credentials, mail or production data used.
    expect(ALLOWED_ADMIN_IDENTITIES).toHaveLength(4);
    expect(ALLOWED_ADMIN_IDENTITIES.map((identity) => identity.email)).toEqual([
      "rishit.singh@studio.xyz",
      "harsheel.chawda@studio.xyz",
      "raunak.singh@studio.xyz",
      "navleen.malhotra@studio.xyz",
    ]);
    expect(await prisma.user.count()).toBe(0);

    // Actual pinned registry defaults provision exactly four pending admins.
    const firstBootstrap = await bootstrapAdmins(prisma);
    expect(firstBootstrap.created).toBe(4);
    expect(firstBootstrap.existing).toBe(0);
    const secondBootstrap = await bootstrapAdmins(prisma);
    expect(secondBootstrap.created).toBe(0);
    expect(secondBootstrap.existing).toBe(4);

    const pendingRows = await prisma.user.findMany({ orderBy: { email: "asc" } });
    expect(pendingRows).toHaveLength(4);
    expect(pendingRows.map((row) => row.email).sort()).toEqual(
      ALLOWED_ADMIN_IDENTITIES.map((identity) => identity.email).sort(),
    );
    for (const row of pendingRows) {
      expect(row.state).toBe("PENDING");
      expect(row.role).toBe("ADMIN");
      expect(row.passwordHash).toBeNull();
    }

    const identities = ALLOWED_ADMIN_IDENTITIES.map((identity) => {
      const row = pendingRows.find((candidate) => candidate.email === identity.email);
      if (!row) throw new Error(`Pinned identity row missing for ${identity.email}`);
      return {
        name: identity.name,
        email: identity.email,
        userId: row.id,
        password: `P1-${identity.email.split("@")[0]}-${randomBytes(12).toString("base64url")}9!aA`,
      };
    });
    expect(new Set(identities.map((identity) => identity.password)).size).toBe(4);

    const cookies: string[] = [];
    for (const identity of identities) {
      const invite = await issueInviteToken(prisma, { email: identity.email });
      const activateResponse = await activateRoute(
        jsonRequest("/api/auth/activate", {
          method: "POST",
          body: { token: invite.token, password: identity.password },
          ip: uniqueIp("activate"),
        }),
      );
      expect(activateResponse.status).toBe(200);
      expect(await activateResponse.json()).toMatchObject({ ok: true });

      const activated = await prisma.user.findUniqueOrThrow({ where: { id: identity.userId } });
      expect(activated.state).toBe("ACTIVE");
      expect(activated.role).toBe("ADMIN");
      expect(activated.activatedAt).not.toBeNull();
      expect(activated.passwordHash).toMatch(/^pbkdf2_sha256\$600000\$/);

      // Preserve regression coverage for legacy accounts already flagged for a forced change.
      const temporary = `Legacy-${randomBytes(16).toString("base64url")}9!aA`;
      await prisma.user.update({ where: { id: identity.userId }, data: { mustChangePassword: true, passwordHash: await hashPassword(temporary) } });
      const first = await signInViaApi(identity.email, temporary, uniqueIp("first"));
      const second = await signInViaApi(identity.email, temporary, uniqueIp("second"));
      expect(await first.response.json()).toMatchObject({ mustChangePassword: true });
      const listAs = (cookie: string) => clientsListRoute(jsonRequest("/api/clients", { cookie }));
      expect((await listAs(first.cookie!)).status).toBe(401);
      const change = (password: string) => changePasswordRoute(jsonRequest("/api/auth/change-password", { method: "POST", body: { password }, cookie: first.cookie! }));
      expect((await change("short")).status).toBe(400);
      expect((await change(identity.password)).status).toBe(200);
      expect((await change(identity.password)).status).toBe(409);
      expect((await listAs(first.cookie!)).status).toBe(200);
      expect((await listAs(second.cookie!)).status).toBe(401);
      expect((await signInViaApi(identity.email, temporary, uniqueIp("old"))).response.status).toBe(401);
      expect((await prisma.user.findUniqueOrThrow({ where: { id: identity.userId } })).mustChangePassword).toBe(false);

      const signedIn = await signInViaApi(
        identity.email,
        identity.password,
        uniqueIp("signin"),
      );
      expect(signedIn.response.status).toBe(200);
      expect(signedIn.cookieValue).toBeTruthy();
      expect(signedIn.cookie).not.toBeNull();
      expect(await signedIn.response.json()).toMatchObject({
        ok: true,
        user: { name: identity.name, email: identity.email },
      });
      cookies.push(signedIn.cookie!);
    }
    expect(cookies).toHaveLength(4);

    // Every active identity can access the same synthetic lead regardless of
    // who owns or created it.
    const tag = freshDb.name.match(/_([0-9a-f]{8})_test$/)?.[1] ?? freshDb.name;
    const brandName = `Phase 1 Shared Lead ${tag}`;
    const futureIso = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString();
    const created = await clientsCreateRoute(
      jsonRequest("/api/clients", {
        method: "POST",
        cookie: cookies[0],
        body: {
          brandName,
          ownerId: identities[0]!.userId,
          nextAction: "Initial synthetic acceptance follow-up",
          nextActionAt: futureIso,
          priority: "WARM",
          contacts: [
            {
              name: `Phase 1 Contact ${tag}`,
              email: `phase1-contact-${tag}@example.test`,
              phone: "+91 90000 00000",
            },
          ],
        },
      }),
    );
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as {
      client: { id: string; version: number; ownerId: string; brandName: string };
    };
    const clientId = createdBody.client.id;
    expect(createdBody.client.brandName).toBe(brandName);
    expect(createdBody.client.ownerId).toBe(identities[0]!.userId);
    expect(createdBody.client.version).toBe(0);

    for (let index = 0; index < identities.length; index += 1) {
      const identity = identities[index]!;
      const detailResponse = await clientDetailRoute(
        jsonRequest(`/api/clients/${clientId}`, { cookie: cookies[index] }),
        apiContext(clientId),
      );
      expect(detailResponse.status).toBe(200);
      expect(detailResponse.headers.get("cache-control")).toContain("no-store");
      const detailText = await detailResponse.clone().text();
      expect(detailText).not.toContain("passwordHash");
      const detailBody = (await detailResponse.json()) as {
        client: { id: string; brandName: string; ownerId: string };
      };
      expect(detailBody.client.id).toBe(clientId);
      expect(detailBody.client.brandName).toBe(brandName);
      expect(detailBody.client.ownerId).toBe(identities[0]!.userId);

      const updatedAction = `Updated by ${identity.email} (${tag})`;
      const patchResponse = await clientPatchRoute(
        jsonRequest(`/api/clients/${clientId}`, {
          method: "PATCH",
          cookie: cookies[index],
          body: { expectedVersion: index, nextAction: updatedAction, priority: "WARM" },
        }),
        apiContext(clientId),
      );
      expect(patchResponse.status).toBe(200);
      const patchBody = (await patchResponse.json()) as {
        client: { version: number; nextAction: string; updatedById: string | null; ownerId: string };
      };
      expect(patchBody.client.version).toBe(index + 1);
      expect(patchBody.client.nextAction).toBe(updatedAction);
      expect(patchBody.client.updatedById).toBe(identity.userId);
      expect(patchBody.client.ownerId).toBe(identities[0]!.userId);

      const listResponse = await clientsListRoute(
        jsonRequest(
          `/api/clients?search=${encodeURIComponent(brandName)}&page=1&pageSize=10`,
          { cookie: cookies[index] },
        ),
      );
      expect(listResponse.status).toBe(200);
      const listBody = (await listResponse.json()) as {
        items: Array<{ id: string; brandName: string; version: number }>;
      };
      const listed = listBody.items.find((item) => item.id === clientId);
      expect(listed).toBeDefined();
      expect(listed?.version).toBe(index + 1);
      expect(JSON.stringify(listBody)).not.toContain("passwordHash");
    }

    const finalRow = await prisma.client.findUniqueOrThrow({ where: { id: clientId } });
    expect(finalRow.version).toBe(4);
    expect(finalRow.updatedById).toBe(identities[3]!.userId);

    // Unknown, inactive and pending identities receive one generic denial and
    // no session cookie.
    const unknownEmail = uniqueEmail("unknown");
    const inactiveEmail = uniqueEmail("inactive");
    const pendingEmail = uniqueEmail("pending-extra");
    const syntheticPassword = "Synthetic-Denied-42!";
    await prisma.user.create({
      data: {
        email: inactiveEmail,
        name: "Synthetic Inactive Phase 1",
        role: "ADMIN",
        state: "INACTIVE",
        passwordHash: await hashPassword(syntheticPassword),
        activatedAt: new Date(),
      },
    });
    await prisma.user.create({
      data: {
        email: pendingEmail,
        name: "Synthetic Pending Phase 1",
        role: "ADMIN",
        state: "PENDING",
        passwordHash: await hashPassword(syntheticPassword),
      },
    });

    const denialMessages = new Set<string>();
    for (const [label, email, password] of [
      ["unknown", unknownEmail, syntheticPassword],
      ["inactive", inactiveEmail, syntheticPassword],
      ["pending", pendingEmail, syntheticPassword],
    ] as const) {
      const denied = await signInViaApi(email, password, uniqueIp(`denied-${label}`));
      expect(denied.response.status).toBe(401);
      expect(denied.cookieValue).toBeUndefined();
      const body = (await denied.response.json()) as { error: string };
      denialMessages.add(body.error);
    }
    expect(denialMessages.size).toBe(1);
    expect([...denialMessages][0]).toBe("Invalid email or password.");

    // An expired invitation cannot activate a pending account.
    const expiredEmail = uniqueEmail("expired-invite");
    const expiredPassword = "Synthetic-Expired-42!";
    const expiredUser = await prisma.user.create({
      data: {
        email: expiredEmail,
        name: "Synthetic Expired Invite",
        role: "ADMIN",
        state: "PENDING",
      },
    });
    const expiredToken = generateOpaqueToken();
    await prisma.verificationToken.create({
      data: {
        identifier: expiredEmail,
        purpose: "INVITE",
        tokenHash: await hashAuthToken(expiredToken),
        expiresAt: new Date(Date.now() - 60_000),
      },
    });
    const expiredActivation = await activateRoute(
      jsonRequest("/api/auth/activate", {
        method: "POST",
        body: { token: expiredToken, password: expiredPassword },
        ip: uniqueIp("expired-activate"),
      }),
    );
    expect(expiredActivation.status).toBe(400);
    expect(await expiredActivation.json()).toMatchObject({
      error: "This link is invalid or has expired.",
    });
    const stillPending = await prisma.user.findUniqueOrThrow({ where: { id: expiredUser.id } });
    expect(stillPending.state).toBe("PENDING");
    expect(stillPending.passwordHash).toBeNull();

    // An expired stored session cannot access protected API data.
    await prisma.session.updateMany({
      where: { userId: identities[3]!.userId },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const expiredSessionResponse = await clientsListRoute(
      jsonRequest("/api/clients", { cookie: cookies[3] }),
    );
    expect(expiredSessionResponse.status).toBe(401);
    expect(expiredSessionResponse.headers.get("cache-control")).toContain("no-store");

    // Unauthenticated access is denied too.
    const unauthenticated = await clientDetailRoute(
      jsonRequest(`/api/clients/${clientId}`),
      apiContext(clientId),
    );
    expect(unauthenticated.status).toBe(401);
  });
});
