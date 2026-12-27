import { sha256Hex } from "./tokens";

export type RateLimitPolicy = { limit: number; windowMs: number };

export const SIGN_IN_EMAIL_LIMIT: RateLimitPolicy = { limit: 8, windowMs: 15 * 60 * 1000 };
export const SIGN_IN_IP_LIMIT: RateLimitPolicy = { limit: 30, windowMs: 15 * 60 * 1000 };
export const RECOVERY_REQUEST_LIMIT: RateLimitPolicy = { limit: 5, windowMs: 30 * 60 * 1000 };
export const RECOVERY_REQUEST_IP_LIMIT: RateLimitPolicy = { limit: 20, windowMs: 30 * 60 * 1000 };
export const ACTIVATE_TOKEN_LIMIT: RateLimitPolicy = { limit: 5, windowMs: 15 * 60 * 1000 };
export const ACTIVATE_IP_LIMIT: RateLimitPolicy = { limit: 20, windowMs: 15 * 60 * 1000 };
export const RECOVER_TOKEN_LIMIT: RateLimitPolicy = { limit: 5, windowMs: 15 * 60 * 1000 };
export const RECOVER_IP_LIMIT: RateLimitPolicy = { limit: 20, windowMs: 15 * 60 * 1000 };

/** Raw rate-limit keys are never stored; only a SHA-256 hash is persisted. */
export async function hashRateLimitKey(scope: string, identifier: string): Promise<string> {
  return sha256Hex(`${scope}:${identifier.trim().toLowerCase()}`);
}

type RawCapablePrisma = {
  $executeRaw: (query: TemplateStringsArray, ...values: unknown[]) => Promise<number>;
  $queryRaw: <T = unknown>(query: TemplateStringsArray, ...values: unknown[]) => Promise<T>;
};

/**
 * Atomically increment a fixed-window counter persisted in MySQL
 * (`AuthRateLimit`). Each call writes/reads the hashed key; unknown accounts
 * follow the same path so responses do not reveal account existence.
 */
export async function consumeRateLimit(
  prisma: unknown,
  policy: RateLimitPolicy & {
    scope: string;
    identifier: string;
    now?: Date;
  },
): Promise<{ allowed: boolean; count: number }> {
  const db = prisma as RawCapablePrisma;
  const now = policy.now ?? new Date();
  const cutoff = new Date(now.getTime() - policy.windowMs);
  const key = await hashRateLimitKey(policy.scope, policy.identifier);

  await db.$executeRaw`
    INSERT INTO \`AuthRateLimit\` (\`key\`, \`count\`, \`windowStart\`, \`updatedAt\`)
    VALUES (${key}, 1, ${now}, ${now})
    ON DUPLICATE KEY UPDATE
      \`count\` = IF(\`windowStart\` <= ${cutoff}, 1, \`count\` + 1),
      \`windowStart\` = IF(\`windowStart\` <= ${cutoff}, ${now}, \`windowStart\`),
      \`updatedAt\` = ${now}
  `;

  const rows = await db.$queryRaw<Array<{ count: number | bigint }>>`
    SELECT \`count\` FROM \`AuthRateLimit\` WHERE \`key\` = ${key}
  `;
  const count = Number(rows[0]?.count ?? 0);
  return { allowed: count <= policy.limit, count };
}
