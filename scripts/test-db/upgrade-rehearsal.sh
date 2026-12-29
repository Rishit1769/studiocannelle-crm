#!/usr/bin/env bash
# Applies migrations 01-08, adds synthetic legacy rows, then applies the later
# migrations and checks the rows survive. Creates a new `_test` database on
# loopback MySQL and refuses to reuse an existing one. Never drops anything.
set -euo pipefail
DB="${1:-studiocanelle_upgrade_test}"
[[ "$DB" =~ ^[A-Za-z0-9_]+_test$ && "$DB" != *prod* ]] || { echo "Refusing database name: $DB" >&2; exit 1; }
PORT="${MYSQL_ADMIN_PORT:-3306}"
SQL=(mysql --protocol=TCP -h 127.0.0.1 -P "$PORT" -u "${MYSQL_ADMIN_USER:-root}")
cd "$(dirname "$0")/../.."
"${SQL[@]}" -e "CREATE DATABASE \`$DB\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
q() { "${SQL[@]}" -N "$DB" -e "$1"; }
expect() { local got; got="$(q "$2")"; [[ "$got" == "$3" ]] || { echo "FAIL $1: expected [$3] got [$got]" >&2; exit 1; }; echo "ok  $1"; }
rejects() { if q "$2" >/dev/null 2>&1; then echo "FAIL $1: statement was accepted" >&2; exit 1; fi; echo "ok  $1"; }

later=()
for dir in prisma/migrations/*/; do
  n="$(basename "$dir")"
  if [[ "${n%%_*}" -le 20261228000008 ]]; then "${SQL[@]}" "$DB" < "$dir/migration.sql"; else later+=("$dir"); fi
done
q "INSERT INTO User (id,email,name,role,state,updatedAt) VALUES ('u1','legacy@example.test','Legacy Admin','ADMIN','ACTIVE',NOW(3));
INSERT INTO Client (id,clientCode,brandName,normalizedBrandName,ownerId,nextAction,nextActionAt,updatedAt) VALUES
 ('c1','LEGACY-1','Legacy One','legacy one','u1','Call back','2027-01-05 10:00:00',NOW(3)),
 ('c2','LEGACY-2','Legacy Two','legacy two','u1','Send deck','2027-01-06 10:00:00',NOW(3));"
snapshot="SELECT CONCAT_WS('|',id,clientCode,brandName,ownerId,nextAction,nextActionAt) FROM Client ORDER BY id"
before="$(q "$snapshot")"
for dir in "${later[@]}"; do
  "${SQL[@]}" "$DB" < "$dir/migration.sql"
  expect "legacy clients unchanged after $(basename "$dir")" "$snapshot" "$before"
done

expect "existing rows accept NULL external IDs" "SELECT COUNT(*) FROM Client WHERE externalLeadId IS NULL" 2
q "UPDATE Client SET externalLeadId='EXT-1', importedDetails=JSON_OBJECT('Note','kept') WHERE id='c1'"
rejects "duplicate external ID" "UPDATE Client SET externalLeadId='EXT-1' WHERE id='c2'"
q "INSERT INTO GeneralNote (id,clientId,authorId,body,updatedAt) VALUES ('n1','c1','u1','synthetic',NOW(3))"
rejects "note with unknown client" "INSERT INTO GeneralNote (id,clientId,body,updatedAt) VALUES ('n2','missing','x',NOW(3))"
q "UPDATE GeneralNote SET deletedAt=NOW(3), deletedById='u1' WHERE id='n1'; UPDATE GeneralNote SET deletedAt=NULL, deletedById=NULL WHERE id='n1'"
q "INSERT INTO FollowUpCompletion (id,clientId,actorId,dueAt,action) VALUES ('f1','c1','u1',NOW(3),'Call back')"
q "DELETE FROM Client WHERE id='c1'"
expect "client delete cascades notes and completions" "SELECT (SELECT COUNT(*) FROM GeneralNote)+(SELECT COUNT(*) FROM FollowUpCompletion)" 0
expect "other legacy client remains" "SELECT COUNT(*) FROM Client WHERE id='c2'" 1
echo "Upgrade rehearsal passed on $DB"
