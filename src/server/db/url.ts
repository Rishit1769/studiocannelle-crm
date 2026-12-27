/**
 * Cloudflare Hyperdrive exposes MySQL connection strings with the `mysql://`
 * scheme. The mariadb driver used by @prisma/adapter-mariadb expects
 * `mariadb://`, so normalize the scheme while preserving the rest of the URL
 * (credentials, host, port, database, query parameters) exactly.
 */
export function normalizeMariaDbUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error("Database connection string is empty");
  }

  const normalized = trimmed.replace(/^(mysql|mysql2):\/\//i, "mariadb://");

  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error("Invalid database connection string");
  }

  if (parsed.protocol !== "mariadb:") {
    throw new Error(`Unsupported database URL scheme: ${parsed.protocol}`);
  }
  if (!parsed.hostname) {
    throw new Error("Database connection string is missing a host");
  }

  return normalized;
}
