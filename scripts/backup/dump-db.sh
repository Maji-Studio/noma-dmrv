#!/usr/bin/env bash
set -euo pipefail
umask 077
backup_tools=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=scripts/backup/postgres.sh
source "$backup_tools/postgres.sh"
target='' kind=''
while [[ $# -gt 0 ]]; do
  case $1 in
    --env) target=${2:?Missing environment}; shift 2 ;;
    --kind) kind=${2:?Missing dump kind}; shift 2 ;;
    *) die "Usage: dump-db.sh --env production|staging --kind nightly|pre-reset" ;;
  esac
done
[[ $target == staging || $target == production ]] || die "Invalid environment"
[[ $kind == nightly || $kind == pre-reset ]] || die "Invalid dump kind"
for var in DATABASE_URL DATABASE_CA_CERT DO_BACKUP_SPACE_KEY DO_BACKUP_SPACE_SECRET DO_BACKUP_SPACE_NAME DO_BACKUP_SPACE_REGION; do
  [[ -n ${!var:-} ]] || die "Missing $var"
done
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
client=native
configure_pg "$target" "$client"
pg18 pg_dump && pg18 pg_restore || die "PostgreSQL 18 clients required"
# Name format is parsed by parseDumpTimestamp in retention-core.ts.
file="noma-$target-$(date -u +%Y%m%d-%H%M%S).dump"
pg pg_dump --format=custom --no-owner --no-privileges > "$work/$file" || die "Database dump failed"
# A nightly dump must be a complete backup. A pre-reset dump only has to be
# readable: an empty database still gets reset (nothing to lose).
if [[ $kind == nightly ]]; then verify_archive "$work/$file"; else verify_archive "$work/$file" readable; fi
prefix="noma-dmrv/postgres/$target"
[[ $kind != pre-reset ]] || prefix="$prefix/pre-reset"
pnpm exec tsx "$backup_tools/spaces.ts" upload "$work/$file" "$prefix/$file"
echo "Verified $prefix/$file ($(wc -c < "$work/$file") bytes)"
