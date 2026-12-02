import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const settings: Record<string, string> = {
  DATABASE_URL: "postgresql://test:sentinel@remote.invalid/noma_staging?sslmode=require",
  DATABASE_CA_CERT: "test", DO_BACKUP_SPACE_KEY: "test", DO_BACKUP_SPACE_SECRET: "test",
  DO_BACKUP_SPACE_NAME: "test", DO_BACKUP_SPACE_REGION: "test",
};
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "backup-test-"));
  for (const tool of ["pg_dump", "pg_restore", "pnpm"]) {
    writeFileSync(join(dir, tool), '#!/bin/sh\ntouch "$MARKER"\nexit 99\n', { mode: 0o700 });
  }
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function refused(env: Record<string, string>, target = "staging") {
  const marker = join(dir, "called");
  const result = spawnSync("bash", ["scripts/backup/dump-db.sh", "--env", target, "--kind", "pre-reset"], {
    encoding: "utf8", env: { NODE_ENV: "test", PATH: dir + ":" + process.env.PATH, MARKER: marker, ...env },
  });
  expect(result.status).toBe(1);
  expect(result.stderr + result.stdout).not.toContain("sentinel");
  expect(existsSync(marker)).toBe(false);
  return result.stderr;
}
it.each(Object.keys(settings))("requires %s before running tools", key => {
  expect(refused({ ...settings, [key]: "" })).toContain(key);
});
it.each([
  ["production", "remote.invalid/noma_staging"],
  ["staging", "remote.invalid/noma_prod"],
  ["staging", "localhost/noma_staging"],
  ["staging", "remote.invalid/noma_staging?hostaddr=127.0.0.1"],
  ["staging", "remote.invalid/noma_staging?dbname=noma_prod"],
])("rejects mismatched or overridden target %s %s", (target, path) => {
  refused({ ...settings, DATABASE_URL: "postgresql://test:sentinel@" + path }, target);
});

it.each(["empty", "bad-list", "no-table", "corrupt-data", "upload-failed", "success"])(
  "gates pre-reset uploads on archive and upload verification: %s", scenario => {
    const mock = (tool: string, script: string) =>
      writeFileSync(join(dir, tool), "#!/bin/sh\n" + script, { mode: 0o700 });
    // The shell clears inherited PG* variables, so embed the scenario in the stubs.
    mock("pg_dump", `
      if [ "$1" = --version ]; then echo 'pg_dump (PostgreSQL) 18.2'; exit 0; fi
      [ "$PGSSLMODE" = verify-full ] && [ -s "$PGSSLROOTCERT" ] &&
        [ "$PGDATABASE" = noma_staging ] && [ -z "$PGHOSTADDR" ] || exit 3
      if [ "${scenario}" != empty ]; then echo archive; fi
    `);
    mock("pg_restore", `
      case "$1" in
        --version) echo 'pg_restore (PostgreSQL) 18.2' ;;
        --list)
          [ "${scenario}" != bad-list ] || exit 1
          if [ "${scenario}" != no-table ]; then echo '8; 0 42 TABLE DATA public example owner'; fi ;;
        --file=/dev/null) [ "${scenario}" != corrupt-data ] ;;
        *) exit 1 ;;
      esac
    `);
    mock("pnpm", 'echo "$6" > "$MARKER"\n' + (scenario === "upload-failed" ? "exit 1" : "exit 0"));
    const marker = join(dir, "upload");
    const result = spawnSync("bash", ["scripts/backup/dump-db.sh", "--env", "staging", "--kind", "pre-reset"], {
      encoding: "utf8", env: {
        ...settings, NODE_ENV: "test", PATH: dir + ":" + process.env.PATH, MARKER: marker, PGHOSTADDR: "untrusted",
      },
    });
    expect(result.status, result.stderr).toBe(scenario === "success" ? 0 : 1);
    expect(existsSync(marker)).toBe(["success", "upload-failed"].includes(scenario));
    if (scenario === "success") expect(result.stdout).toMatch(/Verified noma-dmrv\/postgres\/staging\/pre-reset\/noma-staging-/);
    expect(result.stderr + result.stdout).not.toContain("sentinel");
  }
);
