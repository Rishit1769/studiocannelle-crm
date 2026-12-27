#!/usr/bin/env bash
# Create an isolated local test database. Never drops or resets anything.
set -euo pipefail

DB_NAME="${1:-studiocanelle_test}"

if [[ ! "$DB_NAME" =~ ^[A-Za-z0-9_]+_test$ ]]; then
  echo "Refusing: test database name must match ^[A-Za-z0-9_]+_test$ (got: $DB_NAME)" >&2
  exit 1
fi
if [[ "$DB_NAME" == *prod* ]]; then
  echo "Refusing: test database name looks like production (got: $DB_NAME)" >&2
  exit 1
fi

MYSQL_HOST="${MYSQL_ADMIN_HOST:-127.0.0.1}"
MYSQL_PORT="${MYSQL_ADMIN_PORT:-3306}"
MYSQL_USER="${MYSQL_ADMIN_USER:-root}"

case "$MYSQL_HOST" in
  localhost|127.0.0.1|::1|\[::1\]) ;;
  *)
    echo "Refusing: MYSQL_ADMIN_HOST must be a loopback address (got: $MYSQL_HOST)" >&2
    exit 1
    ;;
esac

mysql --protocol=TCP -h "$MYSQL_HOST" -P "$MYSQL_PORT" -u "$MYSQL_USER" \
  -e "CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"

echo "Test database ready: ${DB_NAME}"
echo "Configure (e.g. in .env.test):"
echo "  TEST_DATABASE_URL=mysql://${MYSQL_USER}@${MYSQL_HOST}:${MYSQL_PORT}/${DB_NAME}"
