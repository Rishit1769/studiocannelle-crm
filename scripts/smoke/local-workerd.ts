/**
 * Reproducible local workerd smoke for the Phase 1 CRM stack.
 *
 * What it does:
 *   1. Requires a guarded TEST_DATABASE_URL (loopback, database name `*_test`).
 *   2. Builds the OpenNext Worker (skip with `--skip-build` when already built).
 *   3. Applies Prisma migrations through the controlled Node runner
 *      (`prisma migrate deploy`, DIRECT_DATABASE_URL only).
 *   4. Starts its OWN local `wrangler dev` server on a fresh free port, with a
 *      fresh local persistence directory and a local Hyperdrive connection
 *      string bound to the guarded test database. It never stops or reuses an
 *      already-running server and never uses `--remote`.
 *   5. Generates a per-run synthetic AUTH_SECRET, synthetic active admin
 *      identity, synthetic client fixtures (never logged with credentials).
 *   6. Exercises real HTTP against the local Worker: health, sign-in cookie
 *      flags, session verification, create/read/update with an explicit
 *      synthetic owner, invalid-update rollback, stale-version conflict,
 *      concurrent client codes, sign-out revocation.
 *   7. Removes its exact synthetic rows and rate-limit keys from the guarded
 *      test database, stops its own server and removes its temp state.
 *
 * Not covered here (see docs/runbooks/staging-smoke.md and
 * docs/phases/phase-1-local-compatibility.md):
 *   - Deployed Cloudflare staging smoke, remote MySQL/TLS and Hyperdrive.
 *   - R2 private attachment retrieval and Durable Object WebSocket flows
 *     (their feature lanes/bindings are still pending).
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { config as loadEnv } from "dotenv";
import { assertSafeTestDatabaseUrl } from "../test-db/guard";
import { createNodePrismaClient, type NodePrismaClient } from "../../src/server/db/node-client";
import { hashRateLimitKey } from "../../src/server/auth/rate-limit";
import { hashPassword } from "../../src/server/auth/password";

loadEnv({ path: ".env.test.local", quiet: true });
loadEnv({ path: ".env.test", quiet: true });

const repoRoot = process.cwd();
const skipBuild = process.argv.includes("--skip-build");

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Smoke assertion failed: ${message}`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function tail(text: string, maxLines = 30): string {
  return text.trim().split("\n").slice(-maxLines).join("\n");
}

function toHyperdriveLocalUrl(raw: string): string {
  // Wrangler's local Hyperdrive connection string expects mysql:// (the app's
  // adapter normalizes it back to mariadb:// inside the Worker).
  const trimmed = raw.trim();
  if (/^(mysql|mysql2|mariadb):\/\//i.test(trimmed)) {
    return trimmed.replace(/^(mysql|mysql2|mariadb):\/\//i, "mysql://");
  }
  return trimmed;
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close((error) => {
        if (error) reject(error);
        else if (!port) reject(new Error("Unable to allocate a local port."));
        else resolve(port);
      });
    });
  });
}

type SocketCloseResult = { code: number; reason: string };

type TestWebSocket = {
  waitForMessage: (timeoutMs?: number) => Promise<string>;
  waitForClose: (timeoutMs?: number) => Promise<SocketCloseResult>;
  destroy: () => void;
};

type MessageWaiter = {
  resolve: (value: string) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type CloseWaiter = {
  resolve: (value: SocketCloseResult) => void;
  timer: ReturnType<typeof setTimeout>;
};

function createTestWebSocket(socket: Socket, head: Buffer): TestWebSocket {
  let buffer = Buffer.from(head);
  const messages: string[] = [];
  const messageWaiters: MessageWaiter[] = [];
  const closeWaiters: CloseWaiter[] = [];
  let closeResult: SocketCloseResult | null = null;

  const settleClose = (result: SocketCloseResult) => {
    if (closeResult) return;
    closeResult = result;
    for (const waiter of closeWaiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.resolve(result);
    }
    for (const waiter of messageWaiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(`WebSocket closed (${result.code}) before message`));
    }
  };

  const deliverMessage = (value: string) => {
    const waiter = messageWaiters.shift();
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.resolve(value);
      return;
    }
    messages.push(value);
  };

  const parseFrames = () => {
    while (buffer.length >= 2) {
      const first = buffer[0]!;
      const second = buffer[1]!;
      const opcode = first & 0x0f;
      const masked = (second & 0x80) !== 0;
      let length = second & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (buffer.length < 4) return;
        length = buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (buffer.length < 10) return;
        length = Number(buffer.readBigUInt64BE(2));
        offset = 10;
      }
      if (masked) offset += 4;
      if (buffer.length < offset + length) return;
      let payload = buffer.subarray(offset, offset + length);
      if (masked) {
        const mask = buffer.subarray(offset - 4, offset);
        payload = Buffer.from(payload.map((byte: number, index: number) => byte ^ (mask[index % 4] ?? 0)));
      }
      buffer = buffer.subarray(offset + length);
      if (opcode === 0x1) {
        deliverMessage(payload.toString("utf8"));
      } else if (opcode === 0x8) {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
        const reason = payload.length > 2 ? payload.subarray(2).toString("utf8") : "";
        settleClose({ code, reason });
        socket.end();
        return;
      }
      // Ignore pong/other control frames; server sends only generic text events.
    }
  };

  socket.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    parseFrames();
  });
  socket.on("close", () => {
    settleClose({ code: 1006, reason: "" });
  });
  socket.on("error", () => {
    settleClose({ code: 1006, reason: "" });
  });
  parseFrames();

  return {
    waitForMessage(timeoutMs = 5000) {
      const queued = messages.shift();
      if (queued !== undefined) return Promise.resolve(queued);
      if (closeResult) {
        return Promise.reject(new Error(`WebSocket closed (${closeResult.code})`));
      }
      return new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          const index = messageWaiters.findIndex((waiter) => waiter.timer === timer);
          if (index >= 0) messageWaiters.splice(index, 1);
          reject(new Error("Timed out waiting for WebSocket message"));
        }, timeoutMs);
        messageWaiters.push({ resolve, reject, timer });
      });
    },
    waitForClose(timeoutMs = 5000) {
      if (closeResult) return Promise.resolve(closeResult);
      return new Promise<SocketCloseResult>((resolve, reject) => {
        const timer = setTimeout(() => {
          const index = closeWaiters.findIndex((waiter) => waiter.timer === timer);
          if (index >= 0) closeWaiters.splice(index, 1);
          reject(new Error("Timed out waiting for WebSocket close"));
        }, timeoutMs);
        closeWaiters.push({
          resolve,
          timer,
        });
      });
    },
    destroy() {
      socket.destroy();
    },
  };
}

function openTestWebSocket(
  baseUrl: string,
  pathname: string,
  headers: Record<string, string>,
): Promise<{ status: number; ws?: TestWebSocket }> {
  const url = new URL(pathname, baseUrl);
  const key = randomBytes(16).toString("base64");
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (value: { status: number; ws?: TestWebSocket }) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const req = httpRequest({
      hostname: url.hostname,
      port: url.port,
      path: `${url.pathname}${url.search}`,
      method: "GET",
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": key,
        ...headers,
      },
    });
    req.on("response", (res) => {
      res.resume();
      finish({ status: res.statusCode ?? 0 });
    });
    req.on("upgrade", (res, socket, head) => {
      if ((res.statusCode ?? 0) !== 101) {
        socket.destroy();
        finish({ status: res.statusCode ?? 0 });
        return;
      }
      finish({ status: 101, ws: createTestWebSocket(socket, head) });
    });
    req.on("error", (error) => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    });
    req.end();
  });
}

function runSync(
  command: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv; sanitize: (text: string) => string; label: string },
): string {
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    env: options.env ?? process.env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) {
    throw new Error(`${options.label} failed to start: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = options.sanitize(`${result.stdout ?? ""}\n${result.stderr ?? ""}`);
    throw new Error(`${options.label} failed (exit ${String(result.status)}):\n${tail(detail)}`);
  }
  return result.stdout ?? "";
}

async function main(): Promise<void> {
  const testDbUrl = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL);
  // Wrangler's local Hyperdrive parser refuses connection strings with an empty
  // password, even when a local test MySQL user allows passwordless TCP login.
  const parsedDbUrl = new URL(toHyperdriveLocalUrl(testDbUrl));
  if (!parsedDbUrl.password) {
    throw new Error(
      "TEST_DATABASE_URL must include a non-empty password for local Hyperdrive. " +
        "Create a password-protected local test user limited to the *_test database " +
        "and set its URL in .env.test (see docs/phases/phase-1-local-compatibility.md).",
    );
  }
  const runId = randomUUID();
  const marker = `SMOKE ${runId.slice(0, 8)}`;
  const email = `smoke-${runId}@example.test`;
  const emailB = `smoke-rt-${runId}@example.test`;
  const syntheticPassword = `Smoke-${randomBytes(12).toString("base64url")}9!aA`;
  const syntheticIp = `smoke-ip-${runId}`;
  const authSecret = randomBytes(32).toString("hex");

  // Per-run, test-only rate-limit keys (hashed exactly as the auth service does).
  const rateKeys = [
    await hashRateLimitKey("sign-in-email", email),
    await hashRateLimitKey("sign-in-email", emailB),
    await hashRateLimitKey("sign-in-ip", syntheticIp),
  ];

  const sanitize = (text: string): string => {
    let output = text;
    for (const secret of [authSecret, syntheticPassword, testDbUrl]) {
      if (secret) output = output.split(secret).join("[redacted]");
    }
    return output
      .replace(/((?:__Secure-)?authjs\.session-token=)[^;\s"']+/gi, "$1[redacted]")
      .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[redacted-jwt]")
      .replace(/(?:mysql|mysql2|mariadb):\/\/[^\s"']+/gi, "[redacted-db-url]");
  };

  const wranglerBin = path.join(repoRoot, "node_modules", ".bin", "wrangler");
  assert(existsSync(wranglerBin), "wrangler is not installed; run `pnpm install --frozen-lockfile` first.");
  assert(existsSync(path.join(repoRoot, "wrangler.jsonc")), "wrangler.jsonc not found; run from the repo root.");

  let server: ChildProcess | undefined;
  let prisma: NodePrismaClient | undefined;
  let persistDir: string | undefined;
  let serverOutput = "";
  let userId: string | undefined;
  let userIdB: string | undefined;
  const trackedClientIds: string[] = [];
  const trackedCallLogIds: string[] = [];
  const trackedCommentIds: string[] = [];
  const trackedAttachmentIds: string[] = [];
  let primaryError: unknown;
  let cleanupError: unknown;

  const stopOwnServer = async (): Promise<void> => {
    const child = server;
    server = undefined;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const pid = child.pid;
    if (!pid) return;
    try {
      // Negative pid targets only the process group created for this server.
      process.kill(-pid, "SIGTERM");
    } catch {
      try {
        child.kill("SIGTERM");
      } catch {
        // already gone
      }
    }
    await Promise.race([
      new Promise<void>((resolve) => child.once("exit", () => resolve())),
      sleep(5000),
    ]);
    if (child.exitCode === null && child.signalCode === null) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // already gone
      }
      await Promise.race([
        new Promise<void>((resolve) => child.once("exit", () => resolve())),
        sleep(2000),
      ]);
    }
  };

  try {
    // 1. Build the OpenNext Worker unless explicitly skipped.
    if (!skipBuild) {
      process.stdout.write("Building OpenNext Worker...\n");
      runSync("pnpm", ["exec", "opennextjs-cloudflare", "build"], {
        sanitize,
        label: "OpenNext build",
      });
    }

    // 2. Apply migrations through the controlled Node runner with the guarded URL.
    assertSafeTestDatabaseUrl(testDbUrl);
    runSync("pnpm", ["exec", "prisma", "migrate", "deploy"], {
      env: { ...process.env, DIRECT_DATABASE_URL: testDbUrl },
      sanitize,
      label: "Controlled migration runner",
    });
    process.stdout.write("PASS guarded migrations applied via controlled Node runner\n");

    // 3. Start our own wrangler dev server on fresh ports and temp state.
    const port = await getFreePort();
    const inspectorPort = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    persistDir = mkdtempSync(path.join(tmpdir(), "sc-smoke-"));
    const args = [
      "dev",
      "--config",
      "wrangler.jsonc",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--inspector-ip",
      "127.0.0.1",
      "--inspector-port",
      String(inspectorPort),
      "--local",
      // Exposes /__scheduled so the cron handler can be run on demand.
      "--test-scheduled",
      "--persist-to",
      persistDir,
      "--show-interactive-dev-session=false",
      "--log-level",
      "warn",
      "--var",
      `AUTH_SECRET:${authSecret}`,
      "--var",
      `APP_BASE_URL:${baseUrl}`,
    ];
    const serverEnv: NodeJS.ProcessEnv = {
      ...process.env,
      CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: toHyperdriveLocalUrl(testDbUrl),
      WRANGLER_SEND_METRICS: "false",
    };
    const child = spawn(wranglerBin, args, {
      cwd: repoRoot,
      env: serverEnv,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    server = child;
    const capture = (chunk: Buffer): void => {
      serverOutput = sanitize(serverOutput + chunk.toString("utf8")).slice(-20_000);
    };
    child.stdout?.on("data", capture);
    child.stderr?.on("data", capture);

    const deadline = Date.now() + 120_000;
    let healthy = false;
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(
          `Local wrangler dev exited early (code ${String(child.exitCode)}).\n${tail(serverOutput)}`,
        );
      }
      try {
        const response = await fetch(`${baseUrl}/api/health`, {
          signal: AbortSignal.timeout(2_000),
        });
        if (response.status === 200) {
          const body = (await response.json()) as { status?: string; service?: string };
          if (body.status === "ok" && body.service === "studiocanelle-crm") {
            healthy = true;
            break;
          }
        }
      } catch {
        // not listening yet
      }
      await sleep(500);
    }
    assert(healthy, `Local Worker did not become healthy in time.\n${tail(serverOutput)}`);
    process.stdout.write("PASS local workerd health endpoint (HTTP 200, status ok)\n");

    const portal = await fetch(`${baseUrl}/portal/not-a-real-token`, { signal: AbortSignal.timeout(30_000) });
    assert(
      portal.status === 200 && (await portal.text()).includes("This link is not available"),
      `portal page failed in workerd (${portal.status})\n${tail(serverOutput)}`,
    );
    process.stdout.write("PASS client portal page rejects an unknown token in workerd\n");

    // 4. Synthetic active account + direct Node client for exact cleanup.
    prisma = createNodePrismaClient(testDbUrl);
    const user = await prisma.user.create({
      data: {
        email,
        name: "Synthetic Local Smoke Admin",
        role: "ADMIN",
        state: "ACTIVE",
        passwordHash: await hashPassword(syntheticPassword),
        activatedAt: new Date(),
      },
    });
    userId = user.id;

    // The cron handler must run inside workerd and drain the email outbox.
    const job = await prisma.job.create({
      data: {
        type: "email",
        dedupeKey: `smoke-cron-${runId}`,
        payload: { userId: user.id, kind: "digest", href: "/", check: null },
        dueAt: new Date(Date.now() - 1_000),
      },
    });
    try {
      const cron = await fetch(`${baseUrl}/__scheduled?cron=*%2F5+*+*+*+*`, { signal: AbortSignal.timeout(30_000) });
      assert(cron.status === 200, `scheduled trigger returned ${cron.status}\n${tail(serverOutput)}`);
      let state: string = job.state;
      for (let attempt = 0; attempt < 40 && state === "PENDING"; attempt += 1) {
        await sleep(250);
        state = (await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).state;
      }
      // No email provider key exists locally, so a processed job is marked SKIPPED.
      assert(state === "SKIPPED", `cron did not process the outbox job (state ${state})\n${tail(serverOutput)}`);
      process.stdout.write("PASS scheduled handler ran in workerd and processed the email outbox\n");
    } finally {
      await prisma.job.deleteMany({ where: { id: job.id } });
    }
    rateKeys.push(
      await hashRateLimitKey("attachments.upload", user.id),
      await hashRateLimitKey("trash.permanent-delete", user.id),
    );
    type ApiResult = {
      status: number;
      body: Record<string, unknown>;
      setCookies: string[];
    };

    const api = async (
      pathname: string,
      options: {
        method?: string;
        body?: unknown;
        cookie?: string;
        origin?: boolean;
      } = {},
    ): Promise<ApiResult> => {
      const method = options.method ?? "GET";
      const headers: Record<string, string> = {};
      if (options.body !== undefined) headers["Content-Type"] = "application/json";
      if (options.origin !== false && method !== "GET") headers.Origin = baseUrl;
      if (method === "POST") headers["x-forwarded-for"] = syntheticIp;
      if (options.cookie) headers.Cookie = options.cookie;
      const response = await fetch(`${baseUrl}${pathname}`, {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        redirect: "manual",
      });
      const text = await response.text();
      let body: Record<string, unknown> = {};
      try {
        const parsed: unknown = JSON.parse(text);
        if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
      } catch {
        // Non-JSON error page; keep empty body for concise assertions.
      }
      return { status: response.status, body, setCookies: response.headers.getSetCookie() };
    };

    const signInCookie = async (signInEmail: string): Promise<string> => {
      const response = await api("/api/auth/sign-in", {
        method: "POST",
        body: { email: signInEmail, password: syntheticPassword },
      });
      assert(
        response.status === 200 && response.body.ok === true,
        `secondary synthetic sign-in returned ${response.status}`,
      );
      const cookie = response.setCookies.find((value) =>
        /^(?:__Secure-)?authjs\.session-token=/.test(value),
      );
      assert(cookie, "secondary synthetic sign-in did not set a session cookie");
      return cookie.split(";")[0] ?? "";
    };

    // 5. Sign-in, cookie flags, session verification.
    const signIn = await api("/api/auth/sign-in", {
      method: "POST",
      body: { email, password: syntheticPassword },
    });
    assert(signIn.status === 200 && signIn.body.ok === true, `sign-in returned ${signIn.status}`);
    const rawCookie = signIn.setCookies.find((value) =>
      /^(?:__Secure-)?authjs\.session-token=/.test(value),
    );
    assert(rawCookie, "sign-in did not set a session cookie");
    const cookieParts = rawCookie.split(";").map((part) => part.trim());
    const cookiePair = cookieParts[0] ?? "";
    const eqIndex = cookiePair.indexOf("=");
    const cookieName = eqIndex > 0 ? cookiePair.slice(0, eqIndex) : "";
    const cookieValue = eqIndex > 0 ? cookiePair.slice(eqIndex + 1) : "";
    const attributes = cookieParts.slice(1);
    const hasAttribute = (name: string): boolean =>
      attributes.some((attribute) => attribute.toLowerCase() === name.toLowerCase());
    const isSecureName = cookieName === "__Secure-authjs.session-token";
    assert(
      isSecureName || cookieName === "authjs.session-token",
      "unexpected session cookie name",
    );
    assert(cookieValue.length > 20, "session cookie value unexpectedly short");
    assert(
      attributes.some((attribute) => /^HttpOnly$/i.test(attribute)),
      "session cookie missing HttpOnly",
    );
    assert(
      attributes.some((attribute) => /^SameSite=Lax$/i.test(attribute)),
      "session cookie missing SameSite=Lax",
    );
    assert(
      attributes.some((attribute) => /^Path=\/$/i.test(attribute)),
      "session cookie missing Path=/",
    );
    assert(
      hasAttribute("Secure") === isSecureName,
      "Secure flag does not match cookie name convention",
    );
    const maxAge = attributes
      .map((attribute) => /^Max-Age=(\d+)$/i.exec(attribute))
      .find((match): match is RegExpExecArray => match !== null);
    assert(maxAge, "session cookie missing Max-Age");
    assert(
      Number(maxAge[1]) > 28000 && Number(maxAge[1]) <= 28800,
      "session cookie Max-Age is not the 8 hour TTL",
    );
    const cookieHeader = `${cookieName}=${cookieValue}`;
    process.stdout.write(
      `PASS synthetic sign-in with cookie flags (${isSecureName ? "Secure " : ""}HttpOnly, SameSite=Lax, Path=/, 8h TTL)\n`,
    );

    const unauthenticated = await api("/api/clients");
    assert(unauthenticated.status === 401, "unauthenticated /api/clients was not rejected");
    const authenticated = await api("/api/clients", { cookie: cookieHeader });
    assert(authenticated.status === 200, `authenticated /api/clients returned ${authenticated.status}`);
    process.stdout.write("PASS session verification (authenticated 200; missing cookie 401)\n");

    // 6. Create / read / update client with an explicit synthetic owner.
    const futureIso = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const createBody = {
      brandName: `${marker} Alpha`,
      stage: "NEW",
      priority: "WARM",
      ownerId: user.id,
      nextAction: "Synthetic smoke follow-up",
      nextActionAt: futureIso,
    };
    const created = await api("/api/clients", {
      method: "POST",
      cookie: cookieHeader,
      body: createBody,
    });
    assert(created.status === 201, `client create returned ${created.status}`);
    const createdClient = (created.body.client ?? {}) as Record<string, unknown>;
    const ownedBy = (createdClient.owner ?? {}) as Record<string, unknown>;
    const clientId = String(createdClient.id ?? "");
    assert(clientId, "created client has no id");
    trackedClientIds.push(clientId);
    assert(createdClient.ownerId === user.id, "client ownerId is not the explicit synthetic owner");
    assert(ownedBy.id === user.id, "client owner summary is not the explicit synthetic owner");
    assert(
      typeof createdClient.clientCode === "string" && /^CL-\d{4,}$/.test(createdClient.clientCode),
      "client code has unexpected shape",
    );
    assert(createdClient.version === 0, "new client version is not 0");
    assert(createdClient.brandName === createBody.brandName, "created brand name mismatch");

    const readBack = await api(`/api/clients/${encodeURIComponent(clientId)}`, {
      cookie: cookieHeader,
    });
    assert(readBack.status === 200, `client read returned ${readBack.status}`);
    const readClient = (readBack.body.client ?? {}) as Record<string, unknown>;
    assert(readClient.brandName === createBody.brandName, "read brand name mismatch");
    assert(readClient.ownerId === user.id, "read ownerId mismatch");

    const renamedBrand = `${marker} Alpha Renamed`;
    const updated = await api(`/api/clients/${encodeURIComponent(clientId)}`, {
      method: "PATCH",
      cookie: cookieHeader,
      body: { expectedVersion: 0, brandName: renamedBrand },
    });
    assert(updated.status === 200, `client update returned ${updated.status}`);
    const updatedClient = (updated.body.client ?? {}) as Record<string, unknown>;
    assert(updatedClient.version === 1, "updated client version is not 1");
    assert(updatedClient.brandName === renamedBrand, "updated brand name mismatch");
    assert(
      updatedClient.ownerId === user.id || ((updatedClient.owner ?? {}) as Record<string, unknown>).id === user.id,
      "owner changed after unrelated update",
    );
    process.stdout.write(
      `PASS client create/read/update with explicit synthetic owner (${String(createdClient.clientCode)}, version 0 -> 1)\n`,
    );

    // 7. Invalid update must not persist partial changes.
    const invalidUpdate = await api(`/api/clients/${encodeURIComponent(clientId)}`, {
      method: "PATCH",
      cookie: cookieHeader,
      body: { expectedVersion: 1, stage: "LOST" },
    });
    assert(invalidUpdate.status === 400, `invalid update returned ${invalidUpdate.status}`);
    assert(
      invalidUpdate.body.code === "LOST_REASON_REQUIRED",
      "invalid update did not report LOST_REASON_REQUIRED",
    );
    const afterInvalid = await api(`/api/clients/${encodeURIComponent(clientId)}`, {
      cookie: cookieHeader,
    });
    const afterInvalidClient = (afterInvalid.body.client ?? {}) as Record<string, unknown>;
    assert(afterInvalidClient.version === 1, "invalid update changed client version");
    assert(afterInvalidClient.stage === "NEW", "invalid update changed client stage");
    assert(afterInvalidClient.brandName === renamedBrand, "invalid update changed client brand");
    process.stdout.write("PASS invalid update rejected without persisting partial changes\n");

    // 8. Stale update (old expectedVersion) must conflict and not persist.
    const staleUpdate = await api(`/api/clients/${encodeURIComponent(clientId)}`, {
      method: "PATCH",
      cookie: cookieHeader,
      body: { expectedVersion: 0, brandName: `${marker} Stale Attempt` },
    });
    assert(staleUpdate.status === 409, `stale update returned ${staleUpdate.status}`);
    assert(staleUpdate.body.code === "STALE_VERSION", "stale update did not report STALE_VERSION");
    const afterStale = await api(`/api/clients/${encodeURIComponent(clientId)}`, {
      cookie: cookieHeader,
    });
    const afterStaleClient = (afterStale.body.client ?? {}) as Record<string, unknown>;
    assert(afterStaleClient.version === 1, "stale update changed client version");
    assert(afterStaleClient.brandName === renamedBrand, "stale update changed client brand");
    process.stdout.write("PASS stale update conflict rolled back (409 STALE_VERSION, data unchanged)\n");

    // 9. Concurrent creates must allocate unique client codes.
    const parallelCount = 6;
    const parallelResults = await Promise.all(
      Array.from({ length: parallelCount }, (_, index) =>
        api("/api/clients", {
          method: "POST",
          cookie: cookieHeader,
          body: {
            brandName: `${marker} Parallel ${index}`,
            stage: "NEW",
            priority: "WARM",
            ownerId: user.id,
            nextAction: "Synthetic parallel follow-up",
            nextActionAt: futureIso,
          },
        }),
      ),
    );
    const parallelCodes: string[] = [];
    for (const result of parallelResults) {
      assert(result.status === 201, `concurrent client create returned ${result.status} (code ${String(result.body.code ?? "unknown")})`);
      const parallelClient = (result.body.client ?? {}) as Record<string, unknown>;
      const parallelId = String(parallelClient.id ?? "");
      assert(parallelId, "concurrent created client has no id");
      trackedClientIds.push(parallelId);
      const code = String(parallelClient.clientCode ?? "");
      assert(/^CL-\d{4,}$/.test(code), "concurrent client code has unexpected shape");
      parallelCodes.push(code);
      assert(
        parallelClient.ownerId === user.id,
        "concurrent client ownerId is not the explicit synthetic owner",
      );
    }
    assert(
      new Set(parallelCodes).size === parallelCount,
      `concurrent client codes were not unique: ${parallelCodes.join(", ")}`,
    );
    process.stdout.write(
      `PASS concurrent client codes (${parallelCount} parallel creates, ${parallelCount} unique codes)\n`,
    );

    // 10. Authenticated Durable Object realtime transport over local workerd.
    const userB = await prisma.user.create({
      data: {
        email: emailB,
        name: "Synthetic Local Smoke Realtime",
        role: "ADMIN",
        state: "ACTIVE",
        passwordHash: await hashPassword(syntheticPassword),
        activatedAt: new Date(),
      },
    });
    userIdB = userB.id;
    const cookieB = await signInCookie(emailB);

    const contact = await prisma.contact.create({
      data: {
        clientId,
        name: "Synthetic Realtime Contact",
        phone: "+91 90000 00001",
        normalizedPhone: "919000000001",
      },
    });

    let clientVersion = 1;
    const publishNote = async (
      discussion: string,
    ): Promise<{ noteId: string; version: number }> => {
      const response = await api("/api/calls", {
        method: "POST",
        cookie: cookieHeader,
        body: {
          clientId,
          contactId: contact.id,
          expectedClientVersion: clientVersion,
          calledAt: new Date().toISOString(),
          outcome: "INTERESTED",
          discussion,
          nextAction: "Synthetic realtime follow-up",
          nextActionAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        },
      });
      assert(
        response.status === 201,
        `call publication returned ${response.status} (code ${String(response.body.code ?? "unknown")})`,
      );
      const note = (response.body.note ?? {}) as Record<string, unknown>;
      const noteId = String(note.id ?? "");
      assert(noteId, "published call note has no id");
      trackedCallLogIds.push(noteId);
      const client = (response.body.client ?? {}) as Record<string, unknown>;
      const nextVersion = Number(client.version);
      assert(Number.isInteger(nextVersion), "call publication did not return client version");
      clientVersion = nextVersion;
      return { noteId, version: Number(note.version ?? 0) };
    };

    const addComment = async (noteId: string, bodyText: string): Promise<string> => {
      const response = await api(`/api/calls/${encodeURIComponent(noteId)}/comments`, {
        method: "POST",
        cookie: cookieHeader,
        body: { body: bodyText },
      });
      assert(
        response.status === 201,
        `comment create returned ${response.status} (code ${String(response.body.code ?? "unknown")})`,
      );
      const comment = (response.body.comment ?? {}) as Record<string, unknown>;
      const commentId = String(comment.id ?? "");
      assert(commentId, "created comment has no id");
      trackedCommentIds.push(commentId);
      return commentId;
    };

    const connectRealtime = async (
      cookie: string,
      origin: string = baseUrl,
    ): Promise<{ status: number; ws?: TestWebSocket }> =>
      openTestWebSocket(baseUrl, "/api/realtime", { Origin: origin, Cookie: cookie });

    const expectGenericEvent = async (ws: TestWebSocket, label: string): Promise<void> => {
      const raw = await ws.waitForMessage();
      assert(
        raw === '{"type":"invalidate","scope":"calls"}',
        `${label} received a non-generic realtime payload`,
      );
    };

    const connA = await connectRealtime(cookieHeader);
    assert(
      connA.status === 101 && connA.ws,
      `authenticated realtime upgrade A returned ${connA.status}`,
    );
    const connB = await connectRealtime(cookieB);
    assert(
      connB.status === 101 && connB.ws,
      `authenticated realtime upgrade B returned ${connB.status}`,
    );
    const wsA = connA.ws;
    const wsB = connB.ws;

    const noCookieUpgrade = await openTestWebSocket(baseUrl, "/api/realtime", {
      Origin: baseUrl,
    });
    assert(noCookieUpgrade.status === 401, `no-cookie upgrade returned ${noCookieUpgrade.status}`);
    const crossOriginUpgrade = await connectRealtime(cookieHeader, "http://evil.example.test");
    assert(
      crossOriginUpgrade.status === 403,
      `cross-origin upgrade returned ${crossOriginUpgrade.status}`,
    );
    const nonUpgrade = await api("/api/realtime", { cookie: cookieHeader });
    assert(nonUpgrade.status === 426, `non-upgrade realtime request returned ${nonUpgrade.status}`);
    process.stdout.write(
      "PASS realtime upgrade authorization (no cookie 401, cross-origin 403, non-upgrade 426)\n",
    );

    const firstNote = await publishNote(`Synthetic realtime discussion ${runId}`);
    await expectGenericEvent(wsA, "socket A note.created");
    await expectGenericEvent(wsB, "socket B note.created");
    const listB = await api(`/api/calls?clientId=${encodeURIComponent(clientId)}`, {
      cookie: cookieB,
    });
    assert(listB.status === 200, `second-user call list returned ${listB.status}`);
    const listBItems = Array.isArray(listB.body.items)
      ? (listB.body.items as Array<Record<string, unknown>>)
      : [];
    assert(
      listBItems.some((item) => item.id === firstNote.noteId),
      "second user did not read the committed note from MySQL",
    );
    process.stdout.write(
      "PASS realtime two authenticated sockets received generic post-commit note invalidation\n",
    );

    await addComment(firstNote.noteId, `Synthetic realtime comment ${runId}`);
    await expectGenericEvent(wsA, "socket A comment.created");
    await expectGenericEvent(wsB, "socket B comment.created");
    const readResponse = await api(`/api/calls/${encodeURIComponent(firstNote.noteId)}/read`, {
      method: "POST",
      cookie: cookieB,
      body: {},
    });
    assert(readResponse.status === 200, `mark-read route returned ${readResponse.status}`);
    await expectGenericEvent(wsA, "socket A read.changed");
    await expectGenericEvent(wsB, "socket B read.changed");
    const unreadResponse = await api(`/api/calls/${encodeURIComponent(firstNote.noteId)}/read`, {
      method: "DELETE",
      cookie: cookieB,
      body: {},
    });
    assert(unreadResponse.status === 200, `mark-unread route returned ${unreadResponse.status}`);
    await expectGenericEvent(wsA, "socket A read.changed delete");
    await expectGenericEvent(wsB, "socket B read.changed delete");
    process.stdout.write(
      "PASS realtime comment and read invalidation from call routes\n",
    );

    // Revocation: sign out B, then a broadcast closes B's socket but not A's.
    const signOutB = await api("/api/auth/sign-out", {
      method: "POST",
      cookie: cookieB,
      body: {},
    });
    assert(signOutB.status === 200 && signOutB.body.ok === true, "secondary sign-out failed");
    const closeRevokedPromise = wsB.waitForClose();
    await addComment(firstNote.noteId, `Revocation trigger ${runId}`);
    const revokedClose = await closeRevokedPromise;
    assert(
      revokedClose.code === 4401,
      `revoked socket closed with unexpected code ${revokedClose.code}`,
    );
    await expectGenericEvent(wsA, "socket A revocation broadcast");
    const revokedReconnect = await connectRealtime(cookieB);
    assert(
      revokedReconnect.status === 401,
      `revoked cookie reconnect returned ${revokedReconnect.status}`,
    );
    process.stdout.write(
      "PASS realtime revocation closes revoked socket (4401), keeps valid socket, blocks reconnect\n",
    );

    // Session expiry: row expires while JWT still valid; next broadcast closes.
    const cookieB2 = await signInCookie(emailB);
    const connB2 = await connectRealtime(cookieB2);
    assert(connB2.status === 101 && connB2.ws, `fresh B realtime upgrade returned ${connB2.status}`);
    const latestSessionB = await prisma.session.findFirst({
      where: { userId: userB.id, revokedAt: null },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true },
    });
    assert(latestSessionB, "no active session row for realtime expiry check");
    await prisma.session.update({
      where: { id: latestSessionB.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const closeExpiredPromise = connB2.ws.waitForClose();
    await addComment(firstNote.noteId, `Expiry trigger ${runId}`);
    const expiredClose = await closeExpiredPromise;
    assert(
      expiredClose.code === 4401,
      `expired socket closed with unexpected code ${expiredClose.code}`,
    );
    await expectGenericEvent(wsA, "socket A expiry broadcast");
    process.stdout.write("PASS realtime session expiry closes stale socket before broadcast\n");

    // Membership: deactivated admin loses socket on next broadcast.
    const cookieB3 = await signInCookie(emailB);
    const connB3 = await connectRealtime(cookieB3);
    assert(connB3.status === 101 && connB3.ws, `third B realtime upgrade returned ${connB3.status}`);
    await prisma.user.update({ where: { id: userB.id }, data: { state: "INACTIVE" } });
    const closeInactivePromise = connB3.ws.waitForClose();
    await addComment(firstNote.noteId, `Membership trigger ${runId}`);
    const inactiveClose = await closeInactivePromise;
    assert(
      inactiveClose.code === 4401,
      `inactive-member socket closed with unexpected code ${inactiveClose.code}`,
    );
    await expectGenericEvent(wsA, "socket A membership broadcast");
    process.stdout.write(
      "PASS realtime active-admin membership rechecked and inactive socket closed\n",
    );

    // Missed update while disconnected, then reconnect and receive later events.
    wsA.destroy();
    await sleep(250);
    const missedNote = await publishNote(`Missed while disconnected ${runId}`);
    const listMissed = await api(`/api/calls?clientId=${encodeURIComponent(clientId)}`, {
      cookie: cookieHeader,
    });
    assert(listMissed.status === 200, `missed-update call list returned ${listMissed.status}`);
    const missedItems = Array.isArray(listMissed.body.items)
      ? (listMissed.body.items as Array<Record<string, unknown>>)
      : [];
    assert(
      missedItems.some((item) => item.id === missedNote.noteId),
      "missed call note was not recoverable from MySQL after reconnect",
    );
    const reconnectA = await connectRealtime(cookieHeader);
    assert(
      reconnectA.status === 101 && reconnectA.ws,
      `reconnected realtime upgrade returned ${reconnectA.status}`,
    );
    await addComment(firstNote.noteId, `Reconnect trigger ${runId}`);
    await expectGenericEvent(reconnectA.ws, "reconnected socket");
    process.stdout.write(
      "PASS realtime reconnect recovers missed update from authoritative API and receives future events\n",
    );

    // Trash soft-delete/restore routes emit generic invalidation after commit.
    const softDeleteResponse = await api("/api/trash/soft-delete", {
      method: "POST",
      cookie: cookieHeader,
      body: { entityType: "CallLog", entityId: missedNote.noteId, expectedVersion: missedNote.version },
    });
    assert(
      softDeleteResponse.status === 200,
      `call note soft-delete returned ${softDeleteResponse.status}`,
    );
    await expectGenericEvent(reconnectA.ws, "trash soft-delete");
    const restoreResponse = await api("/api/trash/restore", {
      method: "POST",
      cookie: cookieHeader,
      body: {
        entityType: "CallLog",
        entityId: missedNote.noteId,
        expectedVersion: Number(softDeleteResponse.body.version ?? 1),
      },
    });
    assert(restoreResponse.status === 200, `call note restore returned ${restoreResponse.status}`);
    await expectGenericEvent(reconnectA.ws, "trash restore");
    reconnectA.ws.destroy();
    await sleep(200);
    process.stdout.write(
      "PASS realtime Trash soft-delete and restore route invalidation\n",
    );

    // 10b. Private R2 attachment storage through real local workerd emulation:
    // multipart upload with a mixed-case boundary, byte-exact private download,
    // anonymous and hidden-parent denial, Trash restore and explicit purge.
    const attachmentBytes = new TextEncoder().encode(
      `Synthetic R2 attachment ${runId}\n`,
    );
    const attachmentFilename = `smoke-${runId.slice(0, 8)}.txt`;
    const form = new FormData();
    form.set("clientId", clientId);
    form.set(
      "file",
      new Blob([attachmentBytes], { type: "text/plain" }),
      attachmentFilename,
    );
    const serializedForm = new Response(form);
    const serializedType = serializedForm.headers.get("content-type") ?? "";
    const boundaryMatch = /;\s*boundary=(?:"([^"]+)"|([^;]+))/i.exec(serializedType);
    assert(boundaryMatch, "FormData serialization did not produce a multipart boundary");
    const originalBoundary = (boundaryMatch[1] ?? boundaryMatch[2] ?? "").trim();
    assert(originalBoundary.length > 0, "multipart boundary was empty");
    const mixedBoundary = `${originalBoundary}AbCdEf-0123456789`;
    assert(
      /[a-z]/.test(mixedBoundary) && /[A-Z]/.test(mixedBoundary),
      "multipart boundary was not mixed case",
    );
    const serializedBytes = Buffer.from(await serializedForm.arrayBuffer());
    const formBody = Buffer.from(
      serializedBytes.toString("latin1").split(originalBoundary).join(mixedBoundary),
      "latin1",
    );

    const uploadAttachmentResponse = await fetch(`${baseUrl}/api/attachments`, {
      method: "POST",
      headers: {
        Origin: baseUrl,
        Cookie: cookieHeader,
        "Content-Type": `multipart/form-data; boundary=${mixedBoundary}`,
      },
      body: formBody,
    });
    const uploadAttachmentText = await uploadAttachmentResponse.text();
    assert(
      uploadAttachmentResponse.status === 201,
      `attachment upload returned ${uploadAttachmentResponse.status}`,
    );
    assert(
      !uploadAttachmentText.includes("storageKey") &&
        !uploadAttachmentText.includes("attachments/"),
      "attachment upload response exposed an object key",
    );
    const uploadPayload = JSON.parse(uploadAttachmentText) as Record<string, unknown>;
    const uploadedAttachment = (uploadPayload.attachment ?? {}) as Record<string, unknown>;
    const attachmentId = String(uploadedAttachment.id ?? "");
    assert(attachmentId, "uploaded attachment has no id");
    trackedAttachmentIds.push(attachmentId);
    let attachmentVersion = Number(uploadedAttachment.version);
    assert(Number.isInteger(attachmentVersion), "uploaded attachment has no version");
    assert(
      uploadedAttachment.name === attachmentFilename &&
        uploadedAttachment.mimeType === "text/plain" &&
        uploadedAttachment.sizeBytes === attachmentBytes.byteLength,
      "uploaded attachment metadata mismatch",
    );

    const downloadAttachmentBytes = async (
      id: string,
      cookie?: string,
    ): Promise<{ status: number; headers: Headers; bytes: Uint8Array }> => {
      const response = await fetch(
        `${baseUrl}/api/attachments/${encodeURIComponent(id)}/download`,
        {
          headers: cookie ? { Cookie: cookie } : {},
          redirect: "manual",
        },
      );
      return {
        status: response.status,
        headers: response.headers,
        bytes: new Uint8Array(await response.arrayBuffer()),
      };
    };

    const firstDownload = await downloadAttachmentBytes(attachmentId, cookieHeader);
    assert(firstDownload.status === 200, `private attachment download returned ${firstDownload.status}`);
    assert(
      Buffer.from(firstDownload.bytes).equals(Buffer.from(attachmentBytes)),
      "downloaded attachment bytes did not match the uploaded bytes",
    );
    assert(
      /^text\/plain\b/i.test(firstDownload.headers.get("content-type") ?? ""),
      "downloaded attachment content type mismatch",
    );
    assert(
      /^no-store/i.test(firstDownload.headers.get("cache-control") ?? ""),
      "downloaded attachment was not marked no-store",
    );
    assert(
      /^attachment;/i.test(firstDownload.headers.get("content-disposition") ?? ""),
      "downloaded attachment did not use attachment disposition",
    );
    const anonymousDownload = await downloadAttachmentBytes(attachmentId);
    assert(
      anonymousDownload.status === 401,
      `anonymous attachment download returned ${anonymousDownload.status}`,
    );
    const beforeParentDelete = await api(`/api/clients/${encodeURIComponent(clientId)}`, {
      cookie: cookieHeader,
    });
    assert(beforeParentDelete.status === 200, `client read before parent hide returned ${beforeParentDelete.status}`);
    const clientBeforeHide = (beforeParentDelete.body.client ?? {}) as Record<string, unknown>;
    const currentClientVersion = Number(clientBeforeHide.version);
    assert(Number.isInteger(currentClientVersion), "client version missing before parent hide");
    const hideParentResponse = await api("/api/trash/soft-delete", {
      method: "POST",
      cookie: cookieHeader,
      body: { entityType: "Client", entityId: clientId, expectedVersion: currentClientVersion },
    });
    assert(hideParentResponse.status === 200, `parent client soft-delete returned ${hideParentResponse.status}`);
    const hiddenParentDownload = await downloadAttachmentBytes(attachmentId, cookieHeader);
    assert(
      hiddenParentDownload.status === 404,
      `parent-hidden attachment download returned ${hiddenParentDownload.status}`,
    );
    const restoreParentResponse = await api("/api/trash/restore", {
      method: "POST",
      cookie: cookieHeader,
      body: {
        entityType: "Client",
        entityId: clientId,
        expectedVersion: Number(hideParentResponse.body.version),
      },
    });
    assert(restoreParentResponse.status === 200, `parent client restore returned ${restoreParentResponse.status}`);
    const restoredParentDownload = await downloadAttachmentBytes(attachmentId, cookieHeader);
    assert(
      restoredParentDownload.status === 200 &&
        Buffer.from(restoredParentDownload.bytes).equals(Buffer.from(attachmentBytes)),
      "attachment download did not recover after parent restore",
    );

    const softDeleteAttachment = await api("/api/trash/soft-delete", {
      method: "POST",
      cookie: cookieHeader,
      body: { entityType: "Attachment", entityId: attachmentId, expectedVersion: attachmentVersion },
    });
    assert(softDeleteAttachment.status === 200, `attachment soft-delete returned ${softDeleteAttachment.status}`);
    attachmentVersion = Number(softDeleteAttachment.body.version);
    assert(Number.isInteger(attachmentVersion), "attachment version missing after soft-delete");
    const trashedDownload = await downloadAttachmentBytes(attachmentId, cookieHeader);
    assert(trashedDownload.status === 404, `trashed attachment download returned ${trashedDownload.status}`);
    const restoreAttachment = await api("/api/trash/restore", {
      method: "POST",
      cookie: cookieHeader,
      body: { entityType: "Attachment", entityId: attachmentId, expectedVersion: attachmentVersion },
    });
    assert(restoreAttachment.status === 200, `attachment restore returned ${restoreAttachment.status}`);
    attachmentVersion = Number(restoreAttachment.body.version);
    assert(Number.isInteger(attachmentVersion), "attachment version missing after restore");
    const restoredAttachmentDownload = await downloadAttachmentBytes(attachmentId, cookieHeader);
    assert(
      restoredAttachmentDownload.status === 200 &&
        Buffer.from(restoredAttachmentDownload.bytes).equals(Buffer.from(attachmentBytes)),
      "restored attachment download bytes mismatch",
    );

    const purgeTarget = await api("/api/trash/soft-delete", {
      method: "POST",
      cookie: cookieHeader,
      body: { entityType: "Attachment", entityId: attachmentId, expectedVersion: attachmentVersion },
    });
    assert(purgeTarget.status === 200, `attachment second soft-delete returned ${purgeTarget.status}`);
    const purgeVersion = Number(purgeTarget.body.version);
    assert(Number.isInteger(purgeVersion), "attachment version missing before purge");
    const purgeAttachment = await api("/api/trash/permanent-delete", {
      method: "POST",
      cookie: cookieHeader,
      body: {
        entityType: "Attachment",
        entityId: attachmentId,
        expectedVersion: purgeVersion,
        confirmation: `Attachment:${attachmentId}`,
        password: syntheticPassword,
      },
    });
    assert(
      purgeAttachment.status === 200,
      `attachment permanent delete returned ${purgeAttachment.status}`,
    );
    const purgeCounts = (purgeAttachment.body.counts ?? {}) as Record<string, unknown>;
    assert(Number(purgeCounts.attachments) === 1, "attachment purge did not report one removed record");
    const purgedDownload = await downloadAttachmentBytes(attachmentId, cookieHeader);
    assert(purgedDownload.status === 404, `purged attachment download returned ${purgedDownload.status}`);
    const purgedRow = await prisma.attachment.findUnique({
      where: { id: attachmentId },
      select: { id: true },
    });
    assert(!purgedRow, "purged attachment metadata row still exists");
    process.stdout.write(
      "PASS R2 attachment upload (mixed-case multipart boundary), byte download, anonymous/parent-hidden denial, restore and explicit purge\n",
    );

    // 11. Sign-out revokes the stored session; replayed cookie is rejected.
    const signOut = await api("/api/auth/sign-out", {
      method: "POST",
      cookie: cookieHeader,
      body: {},
    });
    assert(signOut.status === 200 && signOut.body.ok === true, `sign-out returned ${signOut.status}`);
    const cleared = signOut.setCookies.find((value) =>
      /^(?:__Secure-)?authjs\.session-token=/.test(value),
    );
    assert(cleared, "sign-out did not clear the session cookie");
    assert(
      /Max-Age=0/i.test(cleared) || /Expires=Thu, 01 Jan 1970/i.test(cleared),
      "sign-out did not expire the session cookie",
    );
    const replayed = await api("/api/clients", { cookie: cookieHeader });
    assert(replayed.status === 401, "revoked session cookie was still accepted");
    const sessionRows = await prisma.session.findMany({ where: { userId: user.id } });
    assert(sessionRows.length >= 1, "no session row was stored for the synthetic sign-in");
    assert(
      sessionRows.every((row) => row.revokedAt !== null),
      "sign-out did not mark the stored session revoked",
    );
    process.stdout.write("PASS sign-out revokes session (replayed cookie 401; stored session revoked)\n");
  } catch (error) {
    primaryError = error;
    if (serverOutput.trim()) process.stderr.write(`${tail(serverOutput)}\n`);
  } finally {
    try {
      await stopOwnServer();
    } catch (error) {
      cleanupError ??= error;
    }
    if (persistDir) {
      try {
        rmSync(persistDir, { recursive: true, force: true });
      } catch {
        // best-effort temp cleanup
      }
    }
    if (prisma) {
      try {
        assertSafeTestDatabaseUrl(testDbUrl);
        const syntheticUserIds = [userId, userIdB].filter(
          (value): value is string => Boolean(value),
        );
        if (syntheticUserIds.length > 0) {
          const db = prisma;
          const markerClients = await db.client.findMany({
            where: { OR: [{ id: { in: trackedClientIds } }, { brandName: { startsWith: marker } }] },
            select: { id: true },
          });
          const clientIds = [...new Set([...trackedClientIds, ...markerClients.map((row) => row.id)])];
          const contacts = clientIds.length
            ? await db.contact.findMany({
                where: { clientId: { in: clientIds } },
                select: { id: true },
              })
            : [];
          const contactIds = contacts.map((row) => row.id);
          const callLogs = await db.callLog.findMany({
            where: {
              OR: [
                { id: { in: trackedCallLogIds } },
                ...(clientIds.length ? [{ clientId: { in: clientIds } }] : []),
                { authorId: { in: syntheticUserIds } },
              ],
            },
            select: { id: true },
          });
          const callLogIds = [...new Set([...trackedCallLogIds, ...callLogs.map((row) => row.id)])];
          const comments = await db.comment.findMany({
            where: {
              OR: [
                { id: { in: trackedCommentIds } },
                ...(callLogIds.length ? [{ callLogId: { in: callLogIds } }] : []),
                { authorId: { in: syntheticUserIds } },
              ],
            },
            select: { id: true },
          });
          const commentIds = [...new Set([...trackedCommentIds, ...comments.map((row) => row.id)])];
          const attachments = await db.attachment.findMany({
            where: {
              OR: [
                { id: { in: trackedAttachmentIds } },
                ...(clientIds.length ? [{ clientId: { in: clientIds } }] : []),
                { uploadedById: { in: syntheticUserIds } },
              ],
            },
            select: { id: true },
          });
          const attachmentIds = [
            ...new Set([...trackedAttachmentIds, ...attachments.map((row) => row.id)]),
          ];

          // FK-safe cleanup: realtime call logs/comments/reads before contacts,
          // clients and users; exact synthetic IDs/filters only.
          if (commentIds.length > 0 || syntheticUserIds.length > 0) {
            await db.mention.deleteMany({
              where: {
                OR: [
                  ...(commentIds.length ? [{ commentId: { in: commentIds } }] : []),
                  { userId: { in: syntheticUserIds } },
                ],
              },
            });
          }
          if (commentIds.length > 0) {
            await db.comment.deleteMany({ where: { id: { in: commentIds } } });
          }
          if (callLogIds.length > 0 || syntheticUserIds.length > 0) {
            await db.noteRead.deleteMany({
              where: {
                OR: [
                  ...(callLogIds.length ? [{ callLogId: { in: callLogIds } }] : []),
                  { userId: { in: syntheticUserIds } },
                ],
              },
            });
          }
          if (callLogIds.length > 0) {
            await db.callLog.deleteMany({ where: { id: { in: callLogIds } } });
          }
          if (attachmentIds.length > 0) {
            await db.attachment.deleteMany({ where: { id: { in: attachmentIds } } });
          }
          if (clientIds.length > 0 || syntheticUserIds.length > 0) {
            await db.callDraft.deleteMany({
              where: {
                OR: [
                  ...(clientIds.length ? [{ clientId: { in: clientIds } }] : []),
                  { authorId: { in: syntheticUserIds } },
                ],
              },
            });
          }
          if (clientIds.length > 0) {
            await db.stageHistory.deleteMany({ where: { clientId: { in: clientIds } } });
            await db.clientService.deleteMany({ where: { clientId: { in: clientIds } } });
            await db.client.updateMany({
              where: { id: { in: clientIds } },
              data: { primaryContactId: null },
            });
            await db.contact.deleteMany({ where: { clientId: { in: clientIds } } });
          }
          const entityIds = [
            ...new Set([
              ...syntheticUserIds,
              ...clientIds,
              ...contactIds,
              ...callLogIds,
              ...commentIds,
              ...attachmentIds,
            ]),
          ];
          await db.activityLog.deleteMany({
            where: {
              OR: [
                { actorId: { in: syntheticUserIds } },
                { entityId: { in: entityIds } },
              ],
            },
          });
          if (clientIds.length > 0) {
            await db.client.deleteMany({ where: { id: { in: clientIds } } });
          }
          await db.authRateLimit.deleteMany({ where: { key: { in: rateKeys } } });
          await db.verificationToken.deleteMany({
            where: { identifier: { in: [email, emailB] } },
          });
          await db.session.deleteMany({ where: { userId: { in: syntheticUserIds } } });
          await db.user.deleteMany({ where: { id: { in: syntheticUserIds } } });

          const remaining = {
            users: await db.user.count({ where: { id: { in: syntheticUserIds } } }),
            clients: await db.client.count({
              where: { OR: [{ id: { in: clientIds } }, { brandName: { startsWith: marker } }] },
            }),
            sessions: await db.session.count({ where: { userId: { in: syntheticUserIds } } }),
            rateKeys: await db.authRateLimit.count({ where: { key: { in: rateKeys } } }),
            activity: await db.activityLog.count({
              where: {
                OR: [
                  { actorId: { in: syntheticUserIds } },
                  { entityId: { in: entityIds } },
                ],
              },
            }),
            stageHistory: clientIds.length
              ? await db.stageHistory.count({ where: { clientId: { in: clientIds } } })
              : 0,
            callLogs: callLogIds.length
              ? await db.callLog.count({ where: { id: { in: callLogIds } } })
              : 0,
            comments: commentIds.length
              ? await db.comment.count({ where: { id: { in: commentIds } } })
              : 0,
            attachments: attachmentIds.length
              ? await db.attachment.count({ where: { id: { in: attachmentIds } } })
              : 0,
          };
          assert(
            Object.values(remaining).every((value) => value === 0),
            `cleanup left synthetic rows: ${JSON.stringify(remaining)}`,
          );
          process.stdout.write(
            `PASS cleanup removed exact synthetic fixtures (${clientIds.length} clients, ${syntheticUserIds.length} users, call logs/comments, attachments metadata, sessions, rate keys)\n`,
          );
        } else {
          await prisma.authRateLimit.deleteMany({ where: { key: { in: rateKeys } } });
          await prisma.verificationToken.deleteMany({
            where: { identifier: { in: [email, emailB] } },
          });
        }
      } catch (error) {
        cleanupError = error;
      } finally {
        try {
          await prisma.$disconnect();
        } catch {
          // ignore disconnect errors
        }
      }
    }
  }

  if (primaryError && cleanupError) {
    const first = primaryError instanceof Error ? primaryError.message : String(primaryError);
    const second = cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
    throw new Error(`${first}\nCleanup also failed: ${second}`);
  }
  if (primaryError) throw primaryError;
  if (cleanupError) throw cleanupError;
  process.stdout.write("Local workerd smoke passed.\n");
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : "Local workerd smoke failed"}\n`);
  process.exitCode = 1;
});
