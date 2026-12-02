#!/usr/bin/env bash
set -euo pipefail
umask 077
backup_tools=$(cd "$(dirname "$0")/backup" && pwd)
# shellcheck source=scripts/backup/postgres.sh
source "$backup_tools/postgres.sh"

usage() {
  cat <<'HELP'
Usage: scripts/restore-db.sh --from FILE.dump|noma-dmrv/postgres/...|latest:production|latest:staging
       [--target local|staging|production] [--db NAME] [--replace]
       [--allow-production]
       scripts/restore-db.sh --counts-only [--target TARGET] [--db NAME] [--allow-production]

Local defaults to a new noma_restore database on localhost:5433. RESTORE_LOCAL_URL
overrides the server credentials. --replace allows replacing an existing local DB.
Remote targets require DATABASE_URL and DATABASE_CA_CERT, a terminal, and the
target database name typed back. They always take a verified safety dump first.
Remote safety dumps and downloaded archives are stored under .backups/.
HELP
}

target=local db='' from='' replace=false counts=false production=false
while [[ $# -gt 0 ]]; do
  case $1 in
    --help|-h) usage; exit 0 ;;
    --from) from=${2:?Missing source}; shift 2 ;;
    --target) target=${2:?Missing target}; shift 2 ;;
    --db) db=${2:?Missing database name}; shift 2 ;;
    --replace) replace=true; shift ;;
    --counts-only) counts=true; shift ;;
    --allow-production) production=true; shift ;;
    *) die "Unknown restore option. See --help." ;;
  esac
done
case $target in
  local)
    db=${db:-noma_restore}
    [[ $db =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || die "Invalid local database name"
    # A loopback URL can still be a tunnel to the cluster: shared names go
    # through --target so the safety dump and typed confirmation apply.
    [[ $db != *prod* && $db != *staging* ]] || die "Use --target for production or staging database names"
    case $db in postgres|template0|template1) die "Reserved database name" ;; esac
    export DATABASE_URL="${RESTORE_LOCAL_URL:-postgresql://postgres:postgres@localhost:5433/postgres}"
    ;;
  staging|production)
    [[ $target != production || $production == true ]] || die "Production requires --allow-production"
    [[ -z $db && $replace == false ]] || die "--db and --replace are local options"
    : "${DATABASE_URL:?Missing DATABASE_URL}" "${DATABASE_CA_CERT:?Missing DATABASE_CA_CERT}"
    ;;
  *) die "Invalid target" ;;
esac
if $counts; then
  [[ -z $from ]] || die "--counts-only cannot take --from"
else
  [[ -n $from ]] || die "Missing --from"
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
client=native
if ! pg18 pg_restore || ! pg18 pg_dump || ! pg18 psql; then
  client=docker
  command -v docker >/dev/null || die "Install PostgreSQL 18 clients or Docker"
fi
echo "Using PostgreSQL 18 tools via $client" >&2
configure_pg "$target" "$client"
if [[ $target == local ]]; then PGDATABASE=$db; fi

sql() {
  pg psql -X --no-password --set=ON_ERROR_STOP=1 "$@" || die "Database command failed"
}
print_counts() {
  sql -qAt -F $'\t' <<'SQL'
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT format('SELECT %L, count(*) FROM %I.%I', schemaname || '.' || tablename, schemaname, tablename)
FROM pg_catalog.pg_tables WHERE schemaname IN ('public', 'drizzle')
ORDER BY schemaname COLLATE "C", tablename COLLATE "C"
\gexec
COMMIT;
SQL
}
if $counts; then print_counts; exit 0; fi

spaces() { pnpm exec tsx "$backup_tools/spaces.ts" "$@"; }
backup_dir="$(dirname "$backup_tools")/../.backups"
case $from in
  latest:production|latest:staging|noma-dmrv/postgres/*)
    key=$from
    if [[ $from == latest:* ]]; then key=$(spaces latest "noma-dmrv/postgres/${from#latest:}/"); fi
    [[ $key =~ ^noma-dmrv/postgres/(production|staging)/(pre-reset/)?noma-(production|staging)-[0-9]{8}-[0-9]{6}\.dump$ ]] &&
      [[ ${BASH_REMATCH[1]} == "${BASH_REMATCH[3]}" ]] || die "Invalid Spaces dump key"
    source_env=${BASH_REMATCH[1]}
    mkdir -p "$backup_dir"
    download_dir=$(mktemp -d "$backup_dir/download.XXXXXXXX")
    archive="$download_dir/${key##*/}"
    spaces download "$key" "$archive"
    ;;
  *) [[ $from == *.dump && -f $from ]] || die "Missing local .dump archive"; archive=$from
     source_env=''
     [[ ${from##*/} =~ ^noma-(production|staging)- ]] && source_env=${BASH_REMATCH[1]} ;;
esac
# Copying one environment's data into the other (production users and
# credentials into staging, or the reverse) is never what a restore means.
if [[ $target != local && -n $source_env && $source_env != "$target" ]]; then
  die "The archive is from $source_env, not $target. Restore it locally instead."
fi
# Verify and replay the same private copy even if the input is later replaced.
cat < "$archive" > "$work/input.dump"
pgwork=$work
[[ $client != docker ]] || pgwork=/work
archive_file="$pgwork/input.dump"
# A remote target is replaced, so it needs a complete application backup. A
# new local database risks nothing, so any readable archive (pre-reset and
# safety dumps of a half-initialized database included) can be inspected there.
if [[ $target == local ]]; then verify_archive "$work/input.dump" readable; else verify_archive "$work/input.dump"; fi
if [[ $target != local ]]; then
  # The file name can be changed; the archive header records the database it
  # was dumped from. A remote target only takes its own data back.
  archive_db=$(sed -n 's/^;[[:space:]]*dbname: //p' "$work/toc" | head -1)
  [[ $archive_db == "$PGDATABASE" ]] ||
    die "The archive was dumped from ${archive_db:-an unknown database}, not $PGDATABASE. Restore it locally instead."
fi

if [[ $target == local ]]; then
  exists=$(PGDATABASE=postgres sql -Atqc "SELECT EXISTS (SELECT FROM pg_database WHERE datname = '$db')")
  case $exists in
    t) $replace || die "Local database exists. Use --replace to replace it." ;;
    f) ;;
    *) die "Could not verify local database state" ;;
  esac
  # Restore completely before replacing a good local copy. Publish by renaming
  # under one transaction. A concurrent create or active connection fails safely.
  token=$(node -p 'require("crypto").randomBytes(10).toString("hex")')
  scratch="noma_restore_new_$token"
  previous="noma_restore_old_$token"
  PGDATABASE=postgres sql -qc "CREATE DATABASE \"$scratch\" TEMPLATE template0"
  if ! PGDATABASE=$scratch pg pg_restore --dbname="$scratch" --no-owner --no-privileges --exit-on-error --single-transaction "$archive_file"; then
    PGDATABASE=postgres sql -qc "DROP DATABASE \"$scratch\""
    die "Restore failed before publishing the local database"
  fi
  swap=''
  if [[ $exists == t ]]; then swap="ALTER DATABASE \"$db\" RENAME TO \"$previous\";"; fi
  if ! PGDATABASE=postgres pg psql -X --no-password --set=ON_ERROR_STOP=1 -qc \
      "BEGIN; $swap ALTER DATABASE \"$scratch\" RENAME TO \"$db\"; COMMIT;"; then
    if PGDATABASE=postgres pg psql -X --no-password -qc "DROP DATABASE IF EXISTS \"$scratch\""; then
      die "Could not replace $db (is something still connected to it?). Removed the restored copy."
    fi
    die "Could not replace $db, and removing the restored copy $scratch failed: drop it by hand."
  fi
  if [[ $exists == t ]]; then PGDATABASE=postgres sql -qc "DROP DATABASE \"$previous\""; fi
else
  echo "Restore archive into $PGDATABASE on $target, replacing public and drizzle." >&2
  # No bypass for either guard: an unattended wipe without a copy is what
  # lost staging on 2026-11-16 (#1727).
  [[ -t 0 ]] || die "A remote restore needs a terminal to type the database name"
  mkdir -p "$backup_dir"
  safety_dir=$(mktemp -d "$backup_dir/safety.XXXXXXXX")
  saved="$safety_dir/noma-$target-$(date -u +%Y%m%d-%H%M%S).dump"
  pg pg_dump --format=custom --no-owner --no-privileges > "$saved.partial" || die "Safety dump failed"
  verify_archive "$saved.partial" readable
  mv "$saved.partial" "$saved"
  echo "Verified safety dump at $saved" >&2
  printf 'Type %s to restore: ' "$PGDATABASE" >&2
  IFS= read -r answer && [[ $answer == "$PGDATABASE" ]] || die "Confirmation failed"

  # Generate the SQL before the wipe. psql owns the transaction so the
  # schema drops roll back too if any archive statement fails.
  pg pg_restore --no-owner --no-privileges --exit-on-error --file=/dev/stdout "$archive_file" > "$work/replay.sql" || die "Cannot generate archive SQL"
  [[ -s $work/replay.sql ]] || die "Empty archive replay"
  # A default public schema is supplied by initdb and omitted by pg_dump.
  # A non-default public schema can instead have its own CREATE in the TOC.
  pg pg_restore --list "$archive_file" > "$work/toc" || die "Unreadable archive"
  awk '$4 == "SCHEMA" && $5 == "-" && $6 == "public"' "$work/toc" > "$work/public.toc"
  pg pg_restore --use-list="$pgwork/public.toc" --no-owner --no-privileges --file=/dev/stdout "$archive_file" > "$work/public.sql" || die "Cannot inspect public schema"
  cat > "$work/reset.sql" <<'SQL'
DROP SCHEMA IF EXISTS drizzle CASCADE;
DROP SCHEMA IF EXISTS public CASCADE;
SQL
  if ! grep -Fxq 'CREATE SCHEMA public;' "$work/public.sql"; then
    echo 'CREATE SCHEMA public;' >> "$work/reset.sql"
  fi
  sql --quiet --single-transaction -f "$pgwork/reset.sql" -f "$pgwork/replay.sql" >/dev/null
fi
print_counts
