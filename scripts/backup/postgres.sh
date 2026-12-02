# Shared by dump-db.sh and restore-db.sh. Callers provide a private temp directory.
die() { echo "$*" >&2; exit 1; }

configure_pg() {
  local target=$1 client=$2
  unset PGHOSTADDR
  # The repo's tsx loads the TypeScript import on any supported Node version.
  # Called by path, not through pnpm, so tests can stub pnpm for uploads only.
  "$backup_tools/../../node_modules/.bin/tsx" "$backup_tools/connection.mjs" "$target" "$client" > "$work/connection"
  # shellcheck disable=SC1091
  source "$work/connection"
  rm "$work/connection"
  if [[ $target != local ]]; then
    printf '%b\n' "${DATABASE_CA_CERT:?Missing DATABASE_CA_CERT}" > "$work/ca.pem"
    chmod 600 "$work/ca.pem"
    PGSSLROOTCERT="$work/ca.pem"
    [[ $client != docker ]] || PGSSLROOTCERT=/work/ca.pem
    export PGSSLROOTCERT
  fi
}

pg18() {
  local version
  version=$("$1" --version 2>/dev/null) && [[ $version =~ PostgreSQL\)\ 18\. ]]
}

pg() (
  local tool=$1
  shift
  # Pass only the validated libpq fields, excluding inherited PGSERVICE,
  # PGHOSTADDR, PGOPTIONS and other routing or TLS overrides.
  export PGGSSENCMODE=disable
  local vars=(PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE PGSSLMODE PGGSSENCMODE)
  [[ -z ${PGHOSTADDR:-} ]] || vars+=(PGHOSTADDR)
  [[ $PGSSLMODE != verify-full ]] || vars+=(PGSSLROOTCERT)
  local opts=() var
  if [[ $client == docker ]]; then
    for var in "${vars[@]}"; do opts+=(-e "$var"); done
    # host-gateway makes host.docker.internal resolve on Linux Docker Engine too.
    docker run --rm -i --add-host=host.docker.internal:host-gateway \
      -v "$work:/work:ro" "${opts[@]}" postgres:18-alpine "$tool" "$@"
  else
    for var in "${!PG@}"; do
      case " ${vars[*]} " in
        *" $var "*) ;;
        *) unset "$var" ;;
      esac
    done
    LC_ALL=C "$tool" "$@"
  fi
)

# verify_archive FILE [full|readable]
# full (default): a complete application backup, with the Drizzle migration
# history and public table data. readable: any archive pg_restore can read in
# full, for copies of a database that may hold no tables yet (pre-reset and
# safety dumps), so an empty target never blocks a reset or a recovery.
verify_archive() {
  local file=$1 mode=${2:-full}
  [[ -s $file ]] || die "Empty dump"
  pg pg_restore --list < "$file" > "$work/toc" || die "Unreadable archive"
  if [[ $mode == full ]]; then
    grep -Eq '^[0-9]+; [0-9]+ [0-9]+ TABLE DATA drizzle __drizzle_migrations ' "$work/toc" ||
      die "Archive has no Drizzle migration history"
    grep -Eq '^[0-9]+; [0-9]+ [0-9]+ TABLE DATA public ' "$work/toc" || die "Archive has no public table data"
  fi
  pg pg_restore --file=/dev/null < "$file" || die "Archive data verification failed"
}
