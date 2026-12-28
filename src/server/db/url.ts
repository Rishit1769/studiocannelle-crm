const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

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

/**
 * The string handed to the driver. MySQL 8's default password plugin needs the
 * server's RSA key on a plaintext connection, and fetching it is safe only when
 * nothing can sit between us and the server: it is enabled for loopback hosts
 * alone. Remote databases must use TLS instead (for example `?ssl=true`).
 */
export function toDriverUrl(rawUrl: string): string {
  const url = normalizeMariaDbUrl(rawUrl);
  const parsed = new URL(url);
  if (!LOOPBACK_HOSTS.has(parsed.hostname) || !parsed.password || parsed.searchParams.has("allowPublicKeyRetrieval")) {
    return url;
  }
  return `${url}${parsed.search ? "&" : "?"}allowPublicKeyRetrieval=true`;
}
