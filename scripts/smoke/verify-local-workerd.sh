#!/usr/bin/env bash
# Reproducible clean-checkout verification on the local MySQL test host.
set -euo pipefail
set +x
if [[ -n "${TEST_DATABASE_URL:-}" ]]; then
  exec pnpm exec tsx scripts/smoke/local-workerd.ts "$@"
fi

# Local loopback root is used only to provision a scoped ephemeral test login.
# Runtime and migration checks use the synthetic schema and login below.
db_name=force_local_smoke_test
user_name="force_smoke_$(openssl rand -hex 6)"
password="$(openssl rand -hex 24)"
mysql_cmd=(mysql --protocol=TCP -h 127.0.0.1 -P 3306 -u root)
pnpm test:db:setup "$db_name"
cleanup() {
  "${mysql_cmd[@]}" >/dev/null 2>&1 <<SQL
DROP USER IF EXISTS '$user_name'@'127.0.0.1';
SQL
}
"${mysql_cmd[@]}" >/dev/null 2>&1 <<SQL
CREATE USER '$user_name'@'127.0.0.1' IDENTIFIED BY '$password';
SQL
trap cleanup EXIT
"${mysql_cmd[@]}" >/dev/null 2>&1 <<SQL
GRANT ALL PRIVILEGES ON \`$db_name\`.* TO '$user_name'@'127.0.0.1';
SQL
TEST_DATABASE_URL="mysql://$user_name:$password@127.0.0.1:3306/$db_name" \
  pnpm exec tsx scripts/smoke/local-workerd.ts "$@"
