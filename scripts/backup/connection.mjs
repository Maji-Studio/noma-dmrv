// Encode validated connection fields for the private shell environment file.
// Never echo a URL (even an invalid URL error can contain the input).
import { isLocalDatabaseTarget } from "../../src/lib/pg-pool-config.ts";

// The managed cluster's database per environment (docs/database.md#backups-and-restore).
const EXPECTED_DATABASE = { production: "noma_prod", staging: "noma_staging" };

const [target, client] = process.argv.slice(2);
const local = target === "local";
function fail(message) {
  console.error(message);
  process.exit(1);
}
try {
  const url = new URL(process.env.DATABASE_URL);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!["postgresql:", "postgres:"].includes(url.protocol) || !host || url.hash ||
      !/^[a-z0-9.:-]+$/i.test(host) || !url.username || !url.password) {
    fail("Invalid DATABASE_URL connection fields");
  }
  if (local !== isLocalDatabaseTarget(url.href)) fail("Database host does not match the target environment");
  // Reject routing/identity overrides instead of validating one target and
  // feeding libpq (or the app's reset command) a different one.
  for (const key of url.searchParams.keys()) {
    if (local && ["host", "hostaddr"].includes(key)) continue;
    if (key !== "sslmode") fail("Unsupported DATABASE_URL query parameter");
  }
  const database = decodeURIComponent(url.pathname.slice(1));
  if (!local && database !== EXPECTED_DATABASE[target]) {
    fail(`Database name does not match the target environment (expected ${EXPECTED_DATABASE[target]})`);
  }
  const localHost = url.searchParams.get("host") ?? host;
  const localAddress = url.searchParams.get("hostaddr");
  if (local && client === "docker" && [localHost, localAddress].some(value => value?.includes("/"))) {
    fail("A local socket override requires native PostgreSQL 18 clients");
  }
  const fields = {
    PGHOST: local && client === "docker" ? "host.docker.internal" : localHost,
    ...(localAddress && client !== "docker" ? { PGHOSTADDR: localAddress } : {}),
    PGPORT: url.port || "5432",
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: local ? "postgres" : database,
    PGSSLMODE: local ? "disable" : "verify-full",
  };
  for (const [key, value] of Object.entries(fields)) {
    if ([...value].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) fail("Invalid control character in database connection");
    process.stdout.write(`export ${key}='${value.replaceAll("'", "'\\''")}'\n`);
  }
} catch {
  fail("Invalid DATABASE_URL");
}
