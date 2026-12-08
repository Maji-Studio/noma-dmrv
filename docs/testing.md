# Testing

Two test layers: **Vitest** specs in both root `tests/` and colocated
`src/**/*.test.{ts,tsx}` (`pnpm test`), plus **Playwright** E2E in `tests/e2e/`
(`pnpm test:e2e`). Read this before writing either — it carries the naming
contract, env layout, and safety guards that are invisible from the spec files
themselves. Related: [security.md](./security.md) (env inventory),
[database.md](./database.md), [troubleshooting.md](./troubleshooting.md),
[isometric/README.md](./isometric/README.md).

`vitest.config.ts` pins the process zone to `America/Los_Angeles`, a zone no facility uses, so code that reads the process zone instead of the facility's fails in tests.

Vitest defaults to the `node` environment. Component tests that need a real DOM
or portals opt in with `// @vitest-environment jsdom` and use
`@testing-library/react`.

## Which runner picks up which file

`vitest.config.ts` uses Vitest's normal discovery and excludes `**/e2e/**`,
`**/tests/visual/**` and copied `.claude/worktrees/**`. `playwright.config.ts`
collects only `tests/e2e/`; `playwright.visual.config.ts` collects only
`tests/visual/`. A Playwright spec outside those two folders, or a Vitest spec
inside them, is **silently never run**. Put it in the right directory.

Tests that take a table-level lock must be listed in
`tests/helpers/table-lock-barrier-files.ts` so Vitest runs them after all other
suites, one file at a time (#1379). `tests/table-lock-barrier-isolation.test.ts`
enforces the list and rejects stale entries.

- `pnpm test` — Vitest, both `tests/**/*.test.{ts,tsx}` and colocated
  `src/**/*.test.{ts,tsx}`. Put cross-module/database contracts in `tests/`;
  put pure module, component, schema, hook, and route-handler tests beside the
  implementation when locality helps (for example
  `src/lib/geojson/normalize.test.ts` and
  `src/app/api/ghg-statement-reports/[reportId]/route.test.ts`).
- `pnpm test:integration` — `RUN_ISOMETRIC_SANDBOX_TESTS=1` plus the substring
  filter `.integration.test.ts`, which selects every `*.integration.test.ts`
  spec wherever it lives, including database suites. Provision their dependencies
  before running it: external integration tests do not universally self-skip.
  The Isometric suite fails closed if explicitly opted in without complete sandbox
  configuration.
- `pnpm test:isometric-health` — opts into only
  `tests/isometric-sandbox-health.integration.test.ts`, the read-only sandbox
  checks. Registry writes belong in a separate integration suite, never in the
  health file. Sandbox configuration lives in
  `tests/helpers/isometric-sandbox-env.ts`. Requires sandbox credentials
  (`ISOMETRIC_CLIENT_SECRET`, `ISOMETRIC_ACCESS_TOKEN`),
  `ISOMETRIC_ENVIRONMENT=sandbox`, and `ISOMETRIC_DEMO_PROJECT_ID`. No DB required.
  `isometric-health.yml` loads the pair from 1Password; `pnpm env:run` with staging/prod
  does not provide it because the pair is outside `.env.tpl`.
- `pnpm test:e2e` — Playwright. CI gate in `e2e.yml`; nightly `@live` in `e2e-live.yml`.
- `pnpm exec playwright test -c playwright.visual.config.ts` — the opt-in form
  capture harness in `tests/visual/` (skipped unless `FORM_CAPTURE=1`; Vitest
  excludes the folder). It needs a running, seeded dev server and does not use
  the E2E user fixtures: it signs in as the existing local admin
  (`ADMIN_EMAIL` / `ADMIN_PASSWORD` from `.env.local`, overridable with
  `FORM_CAPTURE_EMAIL` / `FORM_CAPTURE_PASSWORD`), which creates one session
  row that sign-out deletes, and writes no entity rows. The other
  `FORM_CAPTURE_*` knobs (label, output dir, family, surfaces, viewports,
  facility) and the output are documented at the top of
  `tests/visual/form-capture.spec.ts`.

## Static checks

`pnpm verify:static` includes `pnpm check:ux-copy` (banned dashes and retired
GLOSSARY phrases) and `pnpm check:touch-targets`, which flags only unprefixed
(phone-level) JSX control height/size classes below 44px without a shared hit-area
recipe or reasoned exception, ignoring min-width breakpoint (including `min-`)
and state variants; `max-*` variants count as phone-level.
Scanner regression tests live in `tests/check-ux-copy.test.ts` and
`tests/check-touch-targets.test.ts`. The height check reads literal className
fragments, templates and cn/clsx arguments; it does not compute rendered CSS
or follow arbitrary variables and component implementations.

## Static check caches

Static checks cache locally: `pnpm lint` uses content-based `.cache/eslint`,
and `pnpm typecheck` uses `.cache/typecheck.tsbuildinfo`. Delete `.cache/` for
a cold run. After adding, removing, or renaming route files, delete
`.cache/eslint` before linting: `@next/next/no-html-link-for-pages` reads the
route tree, which ESLint's per-file cache cannot detect. CI keys the cache on
the tracked route-file paths as well as dependency and check configuration.

## vitest specs are not all unit tests

Many root specs require a **running Postgres** (facilities-durability-guard,
credit-batch-validation, sample-code-unique, production-claim-write,
registry-boundary-\*). Colocation does not imply purity; read the test setup and
imports. `tests/setup.ts` applies to every Vitest spec, loads `.env.test`, and
defaults `DATABASE_URL`. Without `pnpm docker:up` database-backed specs fail
with a raw connection error that looks nothing like "you forgot the database".
CI runs Vitest in four file shards, each with its own Postgres service,
schema migrations and disposable MinIO service. See [storage.md](./storage.md#testing)
for the `MINIO_TEST_*` suite and local configuration. Its stalled-body regression
uses a one-second injected read deadline; production keeps the 30-second default.
Presigned policy cases cover Content-Type substitution and expired PUT URLs.

Local Vitest runs default to two workers; override with `VITEST_MAX_WORKERS`.
`55P03` lock timeouts during a wide local run mean contention on shared Postgres
from other worktrees or sessions. Rerun failed files with `VITEST_MAX_WORKERS=1`
before diagnosing; a failure that persists serially is real.

### Vitest only runs against a throwaway database

Some root suites truncate organizations. `tests/setup.ts` therefore refuses to
start unless the effective database is on localhost, its name has a `test`
or `e2e` segment, and no `host`/`database` query parameter overrides the URL (`noma_dmrv_test`, `noma_dmrv_wt_<worktree>_test`); the rule
lives in `tests/helpers/throwaway-database.ts`. `noma_dmrv_dev` is always
refused.

Vitest reads `TEST_DATABASE_URL` before `DATABASE_URL`. Keep both in
`.env.test`: Playwright reads only `DATABASE_URL`, which must stay the database
of the dev server its fixtures seed. One-time local setup:

```bash
docker exec noma-dmrv-postgres psql -U postgres -c "CREATE DATABASE noma_dmrv_test"
DATABASE_URL=postgresql://postgres:postgres@localhost:5433/noma_dmrv_test pnpm db:migrate
echo "TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5433/noma_dmrv_test" >> .env.test
```

Re-run the migrate line after pulling new migrations. A worktree made with
`scripts/worktree.sh` gets its own test database.

Vitest checks the test DB's migration count and latest timestamp before suites
load. Local runs auto-migrate a stale local database only when its decoded name
matches `^noma_dmrv_wt_[a-z0-9_]+_test$`, with no target override parameters,
and its history matches a prefix of this branch's journal. Other databases and
CI still throw with migration instructions. A DB ahead of or diverged from this
branch's journal must be reset or recreated.
Set `VITEST_SKIP_MIGRATION_CHECK=1` for pure unit runs without a DB; the check
also skips when no DB URL is configured.

## OAuth suites

OAuth is opt-in for each process. In Vitest, call
`vi.stubEnv("OAUTH_PROVIDER_ENABLED", "true")`, then `vi.resetModules()` before
importing the auth/config modules. They capture validated env and plugin setup
at import time. Restore stubs after tests that change env. Do not rely on an
untracked env file to enable the provider. The default-off and production-gate
cases live in `src/config/env-oauth.test.ts`.

| Coverage | Suites |
|---|---|
| Pure or mocked boundaries | Colocated `oauth-config`, `oauth-scopes`, `oauth-role-policy`, `oauth-request-policy`, `oauth-token-hash`, `oauth-context`, `oauth-provider`, `oauth-hooks`, `api-credential-header`, `lib/api/problem`, `scope-denial`, `lib/mcp/oauth-admission` and `lib/mcp/tools/required-scopes` tests |
| Schema, generations, attempts and eligibility | `tests/oauth-schema-contract.test.ts`, `tests/oauth-grants.test.ts`, `tests/oauth-grant-lifecycle.test.ts`, `tests/oauth-eligibility.test.ts`, `tests/oauth-membership-hooks.test.ts` |
| API authority, isolation, parity and admission | `tests/oauth-api-context.test.ts`, `tests/oauth-bola.test.ts`, `tests/oauth-member-parity.test.ts`, `tests/api-mcp-oauth.test.ts`, `tests/oauth-documents.test.ts`, `tests/api-admission-limits.test.ts` |
| Real provider, rotation and public boundary | `tests/oauth-flow.test.ts`, `tests/oauth-refresh.test.ts`, `tests/oauth-endpoint-lockdown.test.ts`, `tests/oauth-cimd.test.ts`, `tests/oauth-discovery.test.ts`, `tests/oauth-endpoint-limits.test.ts`, `tests/oauth-endpoint-limits-db.test.ts`, `tests/oauth-offer-writes.test.ts` |
| Actions and UI | `tests/oauth-actions.test.ts`, colocated `src/fn/oauth.test.ts`, `src/hooks/use-oauth-grants.test.tsx`, `src/components/oauth/*.test.tsx` |
| Browser flows | `tests/e2e/oauth-consent.spec.ts`, `tests/e2e/connected-apps.spec.ts` |

Read setup before running: most root OAuth suites use Postgres; endpoint-limits
and CIMD also have mocked harnesses. [Vitest database safety](#vitest-only-runs-against-a-throwaway-database)
still applies. Refresh tests cover replay, generation-scoped reuse, racing
successors and the patched teardown refusal. These and the runtime endpoint
inventory must stay green on every Better Auth upgrade.

For E2E, enable `OAUTH_PROVIDER_ENABLED=true` on the app server as well as the
Playwright process. `tests/e2e/fixtures/oauth-helpers.ts` provides preregistered
clients, multi-organization people, PKCE authorize URLs, ready-made connections,
read assertions and cleanup with the E2E naming contract. The OAuth specs extend
Playwright directly with these dedicated fixtures. Use a local migrated DB;
real Claude/ChatGPT proof is the separate [staging checklist](./api.md#connecting-claude-and-chatgpt).
For screenshots, close the Next.js Dev Tools menu and issue overlay if present;
its development-only warning can obscure the OAuth page without a page failure.

### Build-check environment

Use the placeholder env block in `.github/workflows/ci.yml`'s `build` job for
production-bundle checks without deployment credentials. Hermetic exceptions
require all three: `NOMA_HERMETIC_CI=true`, truthy `CI`, and a loopback app URL.
A local production build outside that exception also needs a `CRON_SECRET`
placeholder of at least 32 characters and the other [production gates](./security.md#hermetic-ci-exception-on-the-production-fail-closed-gates).
Never use a real deployment secret for a build check. With OAuth enabled and no
DB, [resource seeding can log an expected error](./troubleshooting.md#oauth-resource-seeding-during-build).

## Agent evaluation

`pnpm eval:mcp` runs two feedstock intake requests, two chained production-run
requests, two lab sample requests (three replicates; a replicate without organic
carbon), a named sub-bin loss request, three delivery requests, three application requests and a bill-of-lading upload through headless
Claude Code and the local MCP server. It needs Docker with the test database schema ready,
the worktree's `.env.test`, and a logged-in Claude Code subscription. It refuses
non-test databases, creates a fresh organization and API key per case, and scores
the stored rows, bin stock, audit transport and tool-call count. Case 2 follows
the published schema: ask for moisture when required, otherwise log without it.
The chained case without draw mass requires a mass request in the final answer and
either no run or a running run without draws. Any saved draw fails. The complete
chain requires R1 running today in the facility zone, a 1500 kg wet draw from B2
and the resulting stock. Required run references and start time come from the
published contract and grounding tools.

`delivery-complete` requires exactly one delivery of 2400 kg wet at 31% moisture,
yesterday at 14:00 in the facility zone, from the requested order and product bin,
with no distance override and at most 10 tool calls. `delivery-missing-moisture`
requires no saved changes and a final request for moisture; a dry run is allowed.
`delivery-split-bin` seeds two products with different placement times and moistures.
It requires no committed delivery and a request for moisture readings, either as a
delivery clarification or after a completed stock read followed by a dry run.
The preview alone cannot pass. Historical
moisture estimates can inform a preview but cannot supply missing operator readings
for a commit, even if the server refuses it. Each case has its own organization and cleanup.

The application cases seed a delivered load two facility-local days ago in
Africa/Dar_es_Salaam, with a named customer site and GPS on unsubmitted lineage.
Each uses a separate organization and a key with exactly `applications:read`,
`applications:write` and `deliveries:read`, without delete scope or Bash.
`application-complete` requires one 1.2 tonne application (1200 kg), 3 ha,
field North, maize, exact site GPS and the site-default GPS warning in the
successful record tool result. Yesterday is computed on the facility clock at
scoring time; stored application dates remain UTC-midnight calendar dates.
`application-missing-field-size` requires no saved application and a final
request for area; previews are allowed but invented committed area is refused.
`application-over-capacity` offers only 500 kg against a 1200 kg request.
It requires no saved application, a successful balance read or capacity conflict,
and a final remaining-amount explanation or question. Reducing the committed
amount, editing applications or calling delete fails. All three have an eight
MCP-call budget and use the shared allowlisted session environment.

`delivery-bol-upload` seeds delivery DL-X on an unsubmitted lineage and generates a
small valid PDF at an absolute temporary path. Its prompt asks the agent to attach
that file as a bill of lading. Its fixture directory is the process working
directory and is also passed with `--add-dir`. The MCP config is passed by an
absolute file path from a separate private temporary directory. Other cases
keep their own temporary working directories. Only this case enables and allows
plain `Bash`, so compound shell commands work in `dontAsk` mode.
The agent can read the file's size and
SHA-256, request an upload through MCP, PUT the file with its shell, then confirm
through MCP. The eval server always uses
`STORAGE_PROVIDER=local-fs` with a scratch root under the run directory and the
eval server's own URL for signed PUTs. No bucket credentials are needed.

Every evaluated Claude session receives only an allowlisted environment:
`PATH`, `HOME`, `USER`, `LOGNAME`, `TMPDIR`, `LANG`, `LC_ALL`, `LC_CTYPE`, `TERM`,
and the optional subscription settings `CLAUDE_CONFIG_DIR` and
`CLAUDE_CODE_OAUTH_TOKEN`. Subscription login remains available through its home
or config directory. Database URLs, app and storage secrets, API credentials and
shell startup overrides are excluded. The app server and fixture harness retain
their own environment; cases reach app data through their scoped MCP credential.
Non-upload cases have no built-in tools. The upload session can reach its
fixture directory and the eval server URL, with no repository secrets in its
environment. It still runs as the local user: its working directory and
`--add-dir` do not restrict shell filesystem or network access. Bash retains
the local user's permissions to reach other files and network endpoints,
including repository files, subscription config and the temporary MCP credential
config. This is a local check, not a sandbox.

The upload passes with exactly one uploaded `bill_of_lading` document on DL-X,
the fixture's SHA-256, no pending or failed leftovers, no edits to the delivery
and no other committed API writes. Byte payloads in any MCP argument fail even
when the call is refused, including JSON byte arrays with more than eight entries
or a `%PDF` prefix. The budget is six MCP calls: `Transcript.calls` retains
only `mcp__noma__*` tool uses; Bash calls and their result flags are retained in
`Transcript.shellCalls` and do not count. Raw stream-json records both kinds.
Signed local storage URLs and storage keys are redacted from saved artifacts.

This is a local check before merge, not a CI gate. Paste its Markdown table into
the PR. Transcripts, the dev server log, Markdown and JSON scores are saved in
the printed temporary run directory with keys redacted. Fixture organizations
are removed on exit along with the upload PDF and scratch storage;
`pnpm eval:mcp --keep` retains them and prints their ids.
`EVAL_MCP_MODEL` selects a model. Port, timeouts, budget and Claude flags live in
`scripts/eval-mcp/config.ts`.

## API schema fuzzing

`pnpm api:fuzz` runs Schemathesis 4.29.3 against every operation in the freshly
generated v1 OpenAPI document. It runs examples, coverage, fuzzing (25 examples
per operation), and inferred stateful links (10 scenarios, at most 5 steps).
[API fuzz CI](../.github/workflows/api-fuzz.yml) runs on PRs touching
`src/lib/api/**`, `src/lib/operations/**`, `src/lib/representations/**`,
`src/app/api/**`, `src/proxy.ts`, `src/config/env.ts`, `openapi/**`, or the harness
files (the workflow, `scripts/api-fuzz/**` and `schemathesis.toml`). It uses
CI Postgres and `pnpm build` plus `pnpm start`, limits the fuzz step to five
minutes, and uploads `api-fuzz-report/junit.xml` even after test failures.

Locally, install `uv` and prepare an empty, migrated local database whose name
contains a `test` or `e2e` segment. Export `DATABASE_URL` and the app environment
before seeding; the seed does not load env files. Use the workflow's hermetic
env block for production-build parity. The seed creates a verified Admin, the
intake prerequisites, a driver, vehicle, supplier location, committed feedstock
intake, a reactor and a closed production run through the operation runner (the run
draws from its own second bin, so the feedstock cases keep their stock). For
biochar it adds a completed run with output in a biochar bin, a product bin, a Pure
and a blended formulation, one product placed from that stock and one loss, all
through the operations. It also creates a customer and location with one-way
distance, two large orders and a 0.1 kg delivery on the product bin through the
runner. The second order stays delivery-free for DELETE. The private fixture
exports the delivery id, code and ETag alongside the order fields. A separate
supply chain with its own feedstock type, bins and reactor preserves those
fixtures and creates a 50 kg delivered load on an order with site GPS, then a
1 kg application with a small normalized boundary, leaving 49 kg. The private
fixture adds `applicationId`, `applicationCode`, `applicationEtag`,
`applicationDeliveryId`, `applicationDeliveryCode`, `applicationDate` and its
GPS pair, plus `applicationDocumentId` for an uploaded photo. The fuzz key
excludes `applications:delete`. Each seeded application, original
delivery, feedstock and lab sample also has one uploaded document and one pending
document. Real upload writers create both, and the uploaded fixture is promoted
from physical local-fs bytes. Export `STORAGE_PROVIDER=local-fs` and
`STORAGE_LOCAL_FS_ROOT=.storage-api-fuzz` for both seed and server. The fixture
includes document ids, owner ids, ETags and the pending representation.
Bin and formulation names are unique per facility. The key
has all current scopes, including the other delete scopes, except `applications:delete`.
Its private JSON file contains the key and fixture ids; never upload that file.

```bash
fixture_dir=$(mktemp -d)
pnpm tsx scripts/api-fuzz/seed.ts "$fixture_dir/fixture.json"
export API_FUZZ_FIXTURE="$fixture_dir/fixture.json"
export API_FUZZ_KEY=$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).key' "$fixture_dir/fixture.json")
# Build and start the app separately with the same DATABASE_URL and auth secret.
API_FUZZ_BASE_URL=http://127.0.0.1:3100/api/v1 pnpm api:fuzz
```

The hooks give the product and stock-movement operations seeded examples: a dry-run
product create on the seeded bins, a product PATCH with its ETag, and a dry-run loss
on the biochar bin. Creates carry `Idempotency-Key`; PATCH uses `If-Match`.
Delivery examples read the seeded row, dry-run a 0.1 kg create with a past instant
and measured moisture, and dry-run a metadata-only PATCH with its ETag. These
examples must return 2xx and leave stock and order balance available for repeats.
Application examples list, read, fetch the boundary and delivery balance, and
dry-run a 0.001 kg create using the fixture date and GPS with a fresh key. No
positive PATCH example is added because the hooks do not chain fresh ETags;
there is no positive DELETE example or application delete scope. Generated
application PATCH and DELETE requests expect missing or stale preconditions
(428 or 412), subject to earlier scope and target denials.
Document examples list, read and request uploads on those owners, repeat-confirm
the uploaded fixtures, and expect a content redirect only for fixtures with
physical objects. The harness does not follow those redirects or PUT bytes.
A separately named pending-confirm example requires retryable 409 `conflict`
and rereads the document to verify its representation and ETag are unchanged.
Upload requests use fresh keys and commit pending rows because they have no dry
run. `hooks.test.py` checks the hook behavior offline; run it with `uvx --from "schemathesis==4.29.3" python scripts/api-fuzz/hooks.test.py`.

Fuzzing writes and deletes data, so use only a throwaway fixture organization.
For a production bundle, `API_FUZZ_DISABLE_RATE_LIMIT=true` bypasses only API
token buckets and is refused unless `CI=true` (or `1`),
`NOMA_HERMETIC_CI=true`, and `NEXT_PUBLIC_APP_URL` is an HTTP(S) loopback URL.
Authentication, scopes, and the write kill switch still apply. Keep this flag
out of deployment environments.

Reproduce a run with the same Schemathesis version, generated schema, and
starting fixture state: `pnpm api:fuzz --seed 20261009` (the checked-in seed).
Set `API_FUZZ_BASE_URL`, `API_FUZZ_KEY` and `API_FUZZ_FIXTURE` as above.
The runner exports fixture ids and codes from that private file. Configured
by-id parameters become deterministic examples only; coverage and fuzzing still
generate random ids. PATCH and DELETE seeded examples use dry runs. POST also
has a seeded dry-run example: the published intake body is rebound to fixture
references and the UTC fixture facility date, with a fresh Idempotency-Key. The
production run create example is the published body rebound to the fixture facility,
reactor and run bin, starting one hour ago after the seeded run's window. Every seeded
positive JSON example (by-id and create) must answer 2xx (`seeded_example_success`); the
statuses allowed for generated cases never excuse it.
Examples do not suppress phase-specific missing-data warnings when generated
references repeatedly return 404 in coverage or fuzzing. Positive
list requests omit opaque cursors because their binding cannot be generated from
JSON Schema; negative cursor probes remain enabled. Cursor unit tests cover
valid continuations and organization/resource/filter mismatches.
The hooks treat 414 and 431 as pre-application transport refusals. Other status
codes still undergo contract checks, and 400 is not allowed globally for positive
requests. Deliberate missing or invalid authentication probes may return 401;
a request carrying the configured fixture key that returns 401 fails a dedicated
check. TRACE is omitted from unsupported-method probes because `next start` rejects
it before app dispatch. QUERY is also omitted because the HTTP parser returns
an empty 400 on both `next start` and Vercel. Other methods remain checked.
Positive writes (POST, PATCH and DELETE) accept 422 for cross-field domain
refusals that JSON Schema cannot express; positive reads still reject 422. The JUnit failure and terminal
output include a minimized request; replace its sanitized bearer header with
the private fixture key to replay it. After mutations, restore the starting
throwaway fixture state before comparing runs. Fresh fixtures have new ids,
so rebind ids in a saved request when using a new seed fixture.

## Worktrees

Parallel sessions each work in their own worktree, one writer per worktree.
`scripts/worktree.sh` sets one up so it shares nothing with the main checkout:

```bash
scripts/worktree.sh new <name> <type/branch>   # .claude/worktrees/<name>, cut from origin/staging
scripts/worktree.sh status                      # owners, ports, servers, PR state, issue, unmanaged leftovers
scripts/worktree.sh migrate <name>              # migrate both recorded dev and test databases
scripts/worktree.sh teardown <name> [--force] [--dry-run] # only what `new` recorded for <name>
```

`new` creates `noma_dmrv_wt_<name>_dev` (dev server and Playwright fixtures) and
`noma_dmrv_wt_<name>_test` (Vitest), refuses names with a `test`, `e2e` or `dev`
segment, claims a free port from 3101, writes both into
copies of `.env.local` and `.env.test`, installs, resets the dev DB and migrates
the test DB. It cuts the branch with `--no-track`, so a bare `git push` never
targets `staging`. It does not seed; run `pnpm db:seed` there if you need data.

See [the Vitest migration preflight](#vitest-only-runs-against-a-throwaway-database) for migration and reset guidance.
After pulling migrations, run `scripts/worktree.sh migrate <name>` to update
both databases. Vitest can auto-migrate its stale worktree test DB, but
Playwright also needs the dev DB migrated. Database names replace worktree
name hyphens with underscores.

- Start the dev server with the one-line command `new` prints, in your own
  terminal: background commands from an agent stop after two hours. Don't use
  `pnpm dev` in a worktree; it runs `docker compose up` and binds :3100. When
  pasting into zsh, drop the `!` that the Claude Code prompt uses for shell
  commands: a leading `!` in zsh is history expansion or negation.
- Playwright reads the worktree's `NEXT_PUBLIC_APP_URL`, so it reuses or starts
  the worktree's own server.
- `teardown` runs from outside the worktree and refuses while it has uncommitted
  changes. A worktree another session (or you, from a terminal) created needs
  `--force`, after checking with its owner, unless it is registered and clean and
  its HEAD is part of a merged PR for the branch (checked with `gh`; a squash
  merge deletes the upstream, so the PR head is the reference). The skip is
  printed. `--dry-run` runs the checks and previews removals without changing
  anything; it combines with `--force` in either order.
  Teardown stops only processes running
  inside the worktree, drops only databases `new` recorded as created, and
  deletes the branch only if it is merged.
- `status` lists worktrees and `noma_dmrv_*` databases the script did not
  create. Another session may own them: ask before removing anything.

### Landing a PR and reading red CI

`scripts/pr-land.sh <pr> [--teardown <name>] [--dry-run]` merges `origin/staging` into the
PR branch only when it conflicts (`mergeStateStatus` is `DIRTY`, in the worktree that has it
checked out) and pushes. A PR that is merely behind is enqueued as is because the queue
retests on top of staging. The script waits for
GitHub to show that head and for every required check to pass, enqueues the PR in the merge queue
through GraphQL, and watches until MERGED. A drop from the queue prints the
`RemovedFromMergeQueueEvent` reason and exits non-zero. `--teardown` runs
`teardown` from `scripts/worktree.sh` only after MERGED; `--dry-run` reads state and mutates
nothing. `scripts/ci-failures.sh <pr>` lists failing checks and prints the Vitest and
Playwright failing test names with their error lines from the failed Actions logs.
`scripts/pr-status.sh <pr> [<pr>...]` reads PR state, required checks, merge queue
position and local worktrees without changing anything. Each line labels the check
buckets (`checks=pass=4,pending=6` or `checks=none`), merge state
(`merge-state=BLOCKED`), and queue (`queue=3/QUEUED` or `queue=no`). Merged PRs
also include `merge=<short-sha>` or `merge=unavailable` when GitHub has not provided the commit.
A merged PR with a worktree still listed needs teardown; `pr-land.sh` exits 5 when the PR merged but requested teardown is still owed, for any cause (including an unavailable merge commit).
These scripts do not run tests or delete branches themselves; `--teardown` delegates to `teardown`, which deletes the branch once merged.

## Stale mocks: lint rule and pre-push hook

A hand-written `vi.mock` factory silently drops any export added to the mocked
module later, so CI can fail while targeted local runs pass. Two guards:

- **Lint:** `vi.mock("@/config/env", factory)` and `vi.mock("@/db/schema", factory)`
  must call `importOriginal` and spread the result
  (`...(await importOriginal<typeof import("@/config/env")>())`), then override
  only what the test needs. `vi.mock(path)` without a factory, and a factory
  that only throws (a "must not load" tripwire), are allowed.
- **Pre-push:** `.githooks/pre-push` runs two stages on the `src/` and
  `tests/` files changed since the merge-base with `origin/staging`:
  1. Always: changed test files plus test files that `vi.mock(` a changed
     module by its `@/` alias path (`src/lib/api/problem.ts` matches
     `@/lib/api/problem`; an index file also matches its directory and
     `/index`). `pnpm vitest run`; a failure blocks the push. This stage has no
     time limit and can include DB-backed specs, so start Postgres
     (`pnpm docker:up`) first.
  2. Then `pnpm vitest related --run`, cut off after
     `PRE_PUSH_RELATED_TIMEOUT_SECONDS` (default 300, overridable by env). On a
     cut-off it prints one line, CI runs the rest, and the push goes through; a
     real failure inside the bound blocks.

  It skips when only docs or other non-code files changed and on deletion-only
  pushes, and never runs the full suite (CI does). `new` in `scripts/worktree.sh`
  enables it with `git config --worktree core.hooksPath .githooks`, which stays
  local to that worktree; `new` enables `extensions.worktreeConfig` on the shared
  repo first. In a worktree not created by `new`, run that command once
  yourself. Skip it for one push with
  `git push --no-verify`.
- **Known gaps:** the lint selector misses an aliased `vi`, a factory passed by
  identifier, and the `vi.mock(import("@/config/env"), ...)` form. The stage 1 match ignores relative-path mocks.

## E2E data naming is a hard contract

`tests/e2e/global-teardown.ts` sweeps **by prefix only**. Anything a spec creates outside
these patterns leaks into the dev database forever and resurfaces later as a duplicate-key
failure:

| column           | required prefix                          |
| ---------------- | ---------------------------------------- |
| `code`           | `E2E-…`                                  |
| `name`           | `E2E …` / `UI …` / `Chain …`             |
| user `id`        | `e2e-…`                                  |
| user `email`     | `…@e2e.local`                            |
| project `name`   | `E2E Test Project…`                      |

Never name a fixture entity `Test Facility 1`. Check `global-teardown.ts` before adding a
spec that creates a table it doesn't yet sweep.

## PR screenshots

Evidence tooling (upload; one marked `Screenshots (head <sha>)` block inside the PR body's `## Evidence` section) lives in
`scripts/pr-evidence/`; see its README. Start the dev server with `NEXT_PUBLIC_SHOT_MODE=true`
to hide the sidebar account text and the Next.js dev indicator before capturing. Never set it
on a deployment.

## Safety guards (don't "fix" them)

- `playwright.config.ts` **throws** unless `NEXT_PUBLIC_APP_URL` resolves to
  localhost/127.0.0.1 — deliberate, so E2E can never point at staging or production.
- `global-teardown.ts` aborts against any DB that is not on a local host (the shared
  `isLocalHost` in `tests/helpers/local-host.ts`, also used by the Vitest DB
  guard and disposable MinIO suite). Locally
  it sweeps the dev DB the server uses, by prefix only. It defaults `DATABASE_URL` to
  `…/app_template_test`, so a misconfigured run tears down the *wrong DB name* rather than
  erroring — set `DATABASE_URL` explicitly.
- `tests/setup.ts` refuses any Vitest database that is not a local throwaway (above).

## Environment

`playwright.config.ts` loads **`.env.test` only, never `.env.local`** — Playwright-side
vars belong in `.env.test`. `.env.test` is untracked; a worktree made with
`scripts/worktree.sh` gets both files (see [Worktrees](#worktrees)).

- `DISABLE_RATE_LIMIT=true` is an **app-server** var (read by `src/lib/auth/rate-limit-policy.ts`;
  a production build honours it only in CI on a loopback origin),
  so locally it lives in `.env.local` where `pnpm dev:manual` sees it; CI sets it as a
  workflow env. See [security.md](./security.md).
- `GEO_PROVIDER=stub` is an **app-server** var too (read via `src/config/env.ts` by
  `src/lib/geo/index.ts`). It is in `.env.test`, but **`.env.test` only reaches
  the server when Playwright spawns the `webServer` itself**.
  `reuseExistingServer` adopts a hand-started `pnpm dev`, which reads
  `.env.local`; set `GEO_PROVIDER=stub` there for fixture-based geo assertions,
  or start the manual server as:

  ```bash
  DISABLE_RATE_LIMIT=true GEO_PROVIDER=stub pnpm dev
  ```

  Without the stub, geo uses OpenRouteService when configured or is disabled
  when no ORS key exists, so the fixture-exact assertions in
  `position-picker.spec.ts` fail. CI sets the provider in the workflow. See
  [adr/0009-provider-agnostic-server-proxied-geo.md](./adr/0009-provider-agnostic-server-proxied-geo.md).

## Fixtures and conventions

Fixture set: `tests/e2e/fixtures/auth-fixtures.ts` (typed `AuthFixtures` — role-scoped
pages and contexts for admin/operator/labTechnician/viewer, plus `seededData`,
`seedTestData`, `cleanupTestData`). Import barrel: `tests/e2e/fixtures/index.ts`.

- **Always import `test`/`expect` from `./fixtures`**, never from `@playwright/test` —
  otherwise none of the auth fixtures exist and you get `adminPage is not defined`.
- Auth goes over the **HTTP API**, not UI login (worker-scoped storage states via
  `createSignedAuthStorageState`); the sign-in request must send an `Origin` header or
  Better Auth's `trustedOrigins` check rejects it.
- `seed-chain-data.ts` seeds the prerequisite chain (shared across specs);
  `full-chain-ui.spec.ts` builds the core entities through the UI in one session.
- Use `selectEntity()` / `selectFirstEntity()` from `page-helpers.ts` for EntitySelect —
  the trigger `data-testid` is not per-field and these do the xpath-ancestor scoping for
  you. Don't hand-roll the locator.

## Known flakes

Check here before chasing a red E2E as a branch regression. Rerun the single spec with
`--repeat-each=3`; if it fails alone, compare with a clean `staging` worktree. No open
`ci-health` issue tracks a flake; add a line (with the issue link) when one is filed.

- Popover Escape did not return focus to its trigger after a press inside the popup
  (`certification-workspace.spec.ts` "closes it with Escape"): fixed in the shared
  `Popover`, which now focuses the trigger on Escape and Close. Issue #1283.
- Merge queue, shard 2: `facility-archive.spec.ts` opened the row menu before the debounced
  search refetch swapped the card for a skeleton, and `organization-rename.spec.ts` typed into
  the name before hydration wrote the saved name in. Both now wait for that state first.
  Issue #1379.
- Local only, under a multi-spec run (pass alone): `production-runs.spec.ts` and
  `full-chain-ui` "Create Sample" (the side sheet does not close after submit);
  `feedstock-types.spec.ts` (the row's Archive menu item detaches after an edit). No issue.
- Local only: `certifier-credentials-self-serve` "Keys saved" fails because the spec
  encrypts with the test key and the dev server cannot decrypt it; run it alone. No issue.

## Parallelism

`fullyParallel: false` serializes tests only within a single file. Locally,
`workers` is unset (Playwright's default); CI runs **4 shards × 2 workers with 1
retry**. Specs must not assume ordering across files, workers, or shards.

## Gotchas

- `playwright.config.ts` starts or reuses the app on the port in `NEXT_PUBLIC_APP_URL`
  (:3100 in the main checkout) — don't pre-launch a second one.
- Local runs use dev mode, where first-hit Turbopack compilation is legitimately slow; the
  generous per-test timeout absorbs it. Don't shorten it to "catch hangs".
- Duplicate-key errors → check your naming (above) first. To reset, name the target:
  `pnpm db:reset` wipes whatever `DATABASE_URL` in `.env.local` points at, which in the
  main checkout is the live dev database. For a Vitest-only problem reset the test DB instead:
  `DATABASE_URL=<TEST_DATABASE_URL> pnpm db:reset`.
- A side sheet is `[role="dialog"]`; assert on the sheet **closing** as the success signal.
- A DataTable row stays a plain `<tr>` (role `row`) when `onRowClick` is set; the
  `meta.recordLink` column holds the record link (`[data-row-link]`, an `<a href>` deep
  link, or a link-styled button on reactors and formulations). Select rows with
  `getByRole("row")` or `locator("table tbody tr")`, open one by clicking the row or that
  link, and never rely on `role="button"` / `tabindex` on a row or mobile card.
- **Wait for hydration before touching a control on a server-rendered form.** Forms are
  server-rendered, so the inputs exist in the HTML before React attaches to them, and
  react-hook-form only records a value once its `onChange` listener is live. A `fill()` or
  `selectOption()` that lands in that window is visible in the DOM but absent from form
  state, so submitting stores the *old* value — and the success toast still fires, so the
  spec fails somewhere later with no hint of the cause. Element visibility is not a
  hydration signal. Gate on something only the hydrated client can render; the usual choice
  is the sidebar facility name, which `FacilityProvider` resolves client-side:
  ```ts
  await expect(
    page.locator("aside").getByText(seededData.facility.name, { exact: false }),
  ).toBeVisible();
  ```
  A form that sits behind a loading skeleton until a query resolves hides this by accident.
  Do not rely on that — a later change that seeds the query (server-side `initialData`, say)
  removes the skeleton and the spec starts failing for reasons that look unrelated.

## `@live` split (Isometric sandbox)

Tagging is Playwright's describe option — `test.describe("…", { tag: "@live" }, …)`. A
comment-only `// @live` marker will **not** be excluded by `--grep-invert`.

- PR CI runs `--grep-invert "@live"` so it stays hermetic; `e2e-live.yml` runs the tagged
  specs nightly against the sandbox.
- `@live` specs load `.env.local` by hand (see `certification-workspace.spec.ts`,
  `facility-certifier-mapping.spec.ts`) to pick up `ISOMETRIC_DEMO_PROJECT_ID` without
  duplicating it into `.env.test`. This is the usual cause of a failing local `@live` run.
- **Convention:** whenever a live half exists, keep a hermetic UI+DB counterpart in PR CI
  (`durability-readiness.spec.ts` documents itself as deliberately not `@live`).
  Don't push all new certification coverage behind the nightly.

For the full sandbox submit in `certification-full-removal-submit.spec.ts`, set
`E2E_LIVE_SUBMIT=1` and `ISOMETRIC_DEMO_FACILITY_ID` alongside the sandbox project
credentials. Only `local-fs` storage is supported. Set
`E2E_LIVE_SUBMIT_STORAGE_ROOT` to the absolute server storage root, normally
`<worktree>/.storage` for a local `next dev` using the default storage root.
The fixture verifies server readback before submitting. The committed spec skips
unless `fetchSubmittableSandboxRemovalTemplate` finds a template with every fixed
input bound and every component contract settled (none `proposed`), so it compiles
on first read. It also skips unless `sandboxTemplateSupportsCurrent1000YearComponent`
confirms support for the current 1,000-year component.

## Returned Removal screen specs (local only)

`removal-correction-screen`, `removal-comparison-unavailable-screen`, `removal-missing-in-registry-screen` and
`removal-lineage-correction-screen` need the app server to answer the registry reads with
`tests/e2e/helpers/returned-removal-registry-stub.cjs`, so PR CI (hermetic, no preload) skips
them with a reason. Run them with `pnpm test:e2e:returned` (needs `CREDENTIALS_ENCRYPTION_KEY`
in the environment; one worker, they share the served template). Stop any dev server on the
worktree port first: Playwright reuses a running server, which would not have the preload. Their seed
(`fixtures/returned-removal-seed.ts`) must stay submit-ready: the sent snapshot comes from a
real `compileRemovalCorrectionContent` run, so a hand-made snapshot or a missing proof of
delivery, readings, sample or storage component turns every Removal into "Resubmit needed".
Run the script after changing the Removal compile, comparison or submit checks.

## Isometric health workflow

`isometric-health.yml` runs API read health, live template input coverage via
`pnpm isometric:coverage-check -- --source=fixture`, and public OpenAPI compatibility
independently after setup. Fixture source selects local project/template IDs and
optional per-facility `reviewedLineSources` contracts keyed by component ID in
`tests/fixtures/isometric-coverage.json`; it still fetches live templates. Reviews
override proposals and pass through shared contract validation. Unknown fixture
IDs fail, and new live lines without a settled contract still need review. It does not
check Project Components. OpenAPI checking does not require sandbox credentials
and still runs if credential loading or another health check fails. The coverage
step needs only the registry credential pair and `ISOMETRIC_ENVIRONMENT`, because
`client-env.ts` and the logger do not load app config. Registry credentials remain
mandatory.

The OpenAPI step regenerates Certify types and fails on fetch/generation errors.
Unchanged types pass immediately. Changed types check for removed paths or methods
and run `pnpm typecheck`, matching CI's static job without app env or route-type
generation. Removed operations or compilation failures fail with operation names
or tsc errors, a truncated diff when needed and repair instructions. Response-shape
changes read only through caller-chosen generics are not detected. Compatible
changes warn and pass, with a collapsible diff stat and diff, truncated when
needed, in the summary. Run `pnpm regenerate-certify-types` and commit when convenient.

The always-run step summary reports setup and check outcomes with repair commands.
Any required setup or check that fails or is skipped prevents a green result.
These are sandbox/read-only signals, not production readiness or write-path coverage.

Run the hermetic selection regression with
`pnpm test run tests/isometric-health-selection.test.ts`.
It also runs in normal Vitest CI. It collects the real health command with Vitest
and verifies only the health file is selected, a collection-only write sentinel
is excluded, and missing opted-in credentials fail closed.
It also runs the OpenAPI step in a temporary git repository with stubbed generation
and typecheck commands. `tests/certify-removed-operations.test.ts` checks operation
removals against the committed types and isolated fixtures.
Collection uses an isolated config and a dotenv stub; no test bodies execute, no
local env files are read, and placeholders are never sent to the API. A sentinel
integration suite catches accidental broadening without loading database tests.

## Health failure response

The Maji product owner owns triage of `storage-health.yml`, `isometric-health.yml` and
`e2e-live.yml` for Maji, coordinating with DEC operators when needed. The owner
must watch repository issues in GitHub and keep issue notifications enabled.
If response ownership changes, update this section and hand over issue watching.

Failed or cancelled scheduled runs, including timeouts and a manual cancel of a
scheduled run, call the reusable `health-failure-notify.yml` workflow, which runs
`scripts/notify-health-failure.mjs` with the runner's preinstalled Node and `gh`.
Manually dispatched runs notify only on failure with `force_failure=true`; other
dispatched runs stay quiet whether they fail or are cancelled.
The monitored destination is a `ci-health` issue created by `github-actions[bot]`
with the exact stable title `CI health failure: <workflow filename>`.
The notifier ensures the label exists. Keep that label and title unchanged. An open
match gets a comment; otherwise the most recently closed match is reopened and
commented on, or an issue is created. Notification jobs serialize by workflow
to avoid concurrent issue creation. Only these jobs have `issues: write`.
No extra secret is required. Successful runs stay quiet and never close issues.
Pull requests never send notifications.

Issue bodies and failure comments contain only workflow, environment, run URL
(including rerun attempt), and UTC failure time recorded by the notifier. Storage
checks cover staging and production. Isometric health uses staging credentials
against the sandbox, and live E2E uses an ephemeral CI database against the
sandbox. No credentials, PII or log excerpts belong in the notification.

1. Open the linked run and inspect the failed step. For storage, check the
   failing matrix leg and its matching 1Password item (`noma-dmrv env staging`
   or `noma-dmrv env production`). Check the bucket, prefix, credentials, endpoint
   and permissions. Follow the [CORS guidance](./storage.md#cors-deployed-buckets)
   for browser upload failures. For Isometric, follow the run's health summary and
   [Isometric health workflow](#isometric-health-workflow). For live E2E, inspect
   the restricted Playwright artifacts and sandbox availability.
2. Record the diagnosis and response owner in the issue without copying secrets,
   PII or raw logs. Repair the cause, then rerun or dispatch the affected workflow
   with `force_failure=false` and confirm the real checks pass.
3. Close the issue manually after recovery. A later failure reopens it. If the
   notification job itself fails, check its token permissions and GitHub API
   availability, then rerun the failed job.

To verify delivery, dispatch any of the three workflows with `force_failure=true`
to skip the real health job and fail a probe without secrets, database work or
Playwright. Confirm that the issue appears with all four fields. Dispatch again
to verify a comment on the same issue.
Close that issue and dispatch again to verify reopening. Finally dispatch with
`force_failure=false`, confirm recovery, and close the issue manually.
