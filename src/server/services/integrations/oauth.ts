import { audit, WorkError, type Actor, type WorkDb } from "@/server/services/work/common";

export const PROVIDERS = {
  calendar: { scope: "https://www.googleapis.com/auth/calendar.events", label: "Google Calendar" },
  tasks: { scope: "https://www.googleapis.com/auth/tasks", label: "Google Tasks" },
  gmail: { scope: "https://www.googleapis.com/auth/gmail.readonly", label: "Gmail logging" },
} as const;
export type Provider = keyof typeof PROVIDERS;

export type GoogleConfig = {
  clientId: string; clientSecret: string; redirectUri: string; key: string; fetch: typeof fetch;
};

/** Returns null unless the integration was deliberately configured. */
export function googleConfig(env: Record<string, string | undefined> = process.env): GoogleConfig | null {
  const clientId = env.GOOGLE_CLIENT_ID;
  const clientSecret = env.GOOGLE_CLIENT_SECRET;
  const key = env.INTEGRATION_KEY || env.AUTH_SECRET;
  if (!clientId || !clientSecret || !key || !env.APP_BASE_URL) return null;
  return {
    clientId, clientSecret, key,
    redirectUri: new URL("/api/integrations/google/callback", env.APP_BASE_URL).toString(),
    fetch: (input, init) => fetch(input, init),
  };
}

export function requireGoogle(config: GoogleConfig | null): GoogleConfig {
  if (!config) throw new WorkError(503, "NOT_CONFIGURED", "Google integration is not configured on this server.");
  return config;
}

const encoder = new TextEncoder();
const b64 = (bytes: ArrayBuffer | Uint8Array) => Buffer.from(bytes as Uint8Array).toString("base64url");
const unb64 = (value: string) => new Uint8Array(Buffer.from(value, "base64url"));

const aesKey = async (secret: string) =>
  crypto.subtle.importKey("raw", await crypto.subtle.digest("SHA-256", encoder.encode(`integration:${secret}`)), "AES-GCM", false, ["encrypt", "decrypt"]);

export async function encrypt(secret: string, plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(secret), encoder.encode(plain));
  return `${b64(iv)}.${b64(data)}`;
}
export async function decrypt(secret: string, value: string): Promise<string> {
  const [iv, data] = value.split(".") as [string, string];
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await aesKey(secret), unb64(data));
  return new TextDecoder().decode(plain);
}

const hmacKey = (secret: string) =>
  crypto.subtle.importKey("raw", encoder.encode(`oauth-state:${secret}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);

/** Signed, short-lived and bound to the signed-in user (CSRF protection). */
export async function createState(secret: string, userId: string, provider: Provider, now = Date.now()) {
  const payload = b64(encoder.encode(JSON.stringify({ userId, provider, exp: now + 10 * 60_000 })));
  return `${payload}.${b64(await crypto.subtle.sign("HMAC", await hmacKey(secret), encoder.encode(payload)))}`;
}
export async function readState(secret: string, state: string, userId: string, now = Date.now()): Promise<Provider> {
  const [payload, signature] = state.split(".");
  const valid =
    payload && signature && (await crypto.subtle.verify("HMAC", await hmacKey(secret), unb64(signature), encoder.encode(payload)));
  const data = valid ? (JSON.parse(new TextDecoder().decode(unb64(payload))) as { userId: string; provider: Provider; exp: number }) : null;
  if (!data || data.userId !== userId || data.exp < now || !(data.provider in PROVIDERS)) {
    throw new WorkError(400, "INVALID_STATE", "The connection request expired or is invalid. Start again.");
  }
  return data.provider;
}

export async function consentUrl(config: GoogleConfig, userId: string, provider: Provider): Promise<string> {
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: PROVIDERS[provider].scope,
    access_type: "offline",
    prompt: "consent",
    state: await createState(config.key, userId, provider),
  }).toString();
  return url.toString();
}

async function tokenRequest(config: GoogleConfig, body: Record<string, string>) {
  return config.fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, ...body }).toString(),
  });
}

export async function completeConsent(db: WorkDb, config: GoogleConfig, actor: Actor, code: string, state: string) {
  const provider = await readState(config.key, state, actor.userId);
  const response = await tokenRequest(config, { grant_type: "authorization_code", code, redirect_uri: config.redirectUri });
  const tokens = (await response.json()) as { refresh_token?: string };
  if (!response.ok || !tokens.refresh_token) throw new WorkError(502, "CONNECT_FAILED", "Google did not grant offline access.");
  const data = { secret: await encrypt(config.key, tokens.refresh_token), scopes: PROVIDERS[provider].scope };
  await db.integrationConnection.upsert({
    where: { userId_provider: { userId: actor.userId, provider } },
    create: { userId: actor.userId, provider, ...data },
    update: data,
  });
  await audit(db, actor.userId, "Integration", provider, "integration.connected");
  return provider;
}

async function forget(db: WorkDb, userId: string, provider: Provider) {
  await db.integrationConnection.deleteMany({ where: { userId, provider } });
  if (provider === "calendar") await db.eventSync.deleteMany({ where: { userId } });
  if (provider === "tasks") await db.taskSync.deleteMany({ where: { userId } });
}

/** Returns a fresh access token; a revoked grant removes the connection. */
export async function accessToken(db: WorkDb, config: GoogleConfig, userId: string, provider: Provider): Promise<string> {
  const connection = await db.integrationConnection.findUnique({ where: { userId_provider: { userId, provider } } });
  if (!connection) throw new WorkError(409, "NOT_CONNECTED", `Connect ${PROVIDERS[provider].label} first.`);
  const response = await tokenRequest(config, {
    grant_type: "refresh_token",
    refresh_token: await decrypt(config.key, connection.secret),
  });
  const body = (await response.json()) as { access_token?: string; error?: string };
  if (body.error === "invalid_grant") {
    await forget(db, userId, provider);
    throw new WorkError(409, "ACCESS_REVOKED", "Google access was revoked. Connect again.");
  }
  if (!response.ok || !body.access_token) throw new WorkError(502, "PROVIDER_ERROR", "Google is not available right now.");
  return body.access_token;
}

export async function disconnect(db: WorkDb, config: GoogleConfig | null, actor: Actor, provider: Provider) {
  const connection = await db.integrationConnection.findUnique({ where: { userId_provider: { userId: actor.userId, provider } } });
  if (connection && config) {
    // Best effort: the local token is deleted even if Google cannot be reached.
    await config
      .fetch("https://oauth2.googleapis.com/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: await decrypt(config.key, connection.secret) }).toString(),
      })
      .catch(() => undefined);
  }
  await forget(db, actor.userId, provider);
  await audit(db, actor.userId, "Integration", provider, "integration.disconnected");
}
