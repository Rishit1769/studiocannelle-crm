/**
 * Guard used before any integration test touches a database. Integration
 * commands (including `prisma migrate deploy`) must never target a shared,
 * staging or production database, and must not allow connection options that
 * redirect the driver elsewhere.
 */
export function assertSafeTestDatabaseUrl(raw: string | undefined): string {
  if (!raw || !raw.trim()) {
    throw new Error(
      "TEST_DATABASE_URL is required for integration tests (database name must end in `_test`).",
    );
  }

  const candidate = raw.trim();
  const normalized = candidate.replace(/^(mysql|mysql2):\/\//i, "mariadb://");

  let url: URL;
  try {
    url = new URL(normalized);
  } catch {
    throw new Error("TEST_DATABASE_URL is not a valid database URL.");
  }

  if (url.protocol !== "mariadb:") {
    throw new Error(`Refusing test database with unsupported scheme: ${url.protocol}`);
  }

  if (url.search || url.hash) {
    throw new Error(
      "Refusing test database URL with query parameters or fragments (e.g. socketPath).",
    );
  }

  const databaseName = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (!databaseName) {
    throw new Error("TEST_DATABASE_URL must include a database name.");
  }
  if (/prod/i.test(databaseName) || /prod/i.test(url.hostname)) {
    throw new Error("Refusing test database that looks like production.");
  }
  if (!/^[A-Za-z0-9_]+_test$/.test(databaseName)) {
    throw new Error(
      `Refusing database "${databaseName}": test database names must match ^[A-Za-z0-9_]+_test$ ` +
        '(only ASCII letters, digits and underscores; must end in "_test").',
    );
  }

  const host = url.hostname.toLowerCase();
  const loopback = host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  if (!loopback) {
    throw new Error(
      `Refusing test database host "${url.hostname}": integration tests only allow loopback MySQL.`,
    );
  }

  return candidate;
}
