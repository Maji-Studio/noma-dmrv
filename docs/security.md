# Security Best Practices

What this covers: the security invariants an implementer must not violate — org
tenancy scoping, error/log handling, env validation and fail-closed gates, and
secrets management. Read it before touching `data-access/`, `src/config/env.ts`,
or anything that reads a 1Password item. Route protection, guards and signup
policy live in [auth.md](./auth.md); the tenancy rationale in
[ADR 0010](./adr/0010-shared-schema-org-column-tenancy.md).

## Non-Negotiables

1. Never commit secrets — document env var **names** only, never values, in code,
   comments, docs or tests.
2. Validate user input with Zod (see [forms.md](./forms.md)).
3. Enforce authorization in the data-access layer — every function calls an auth
   guard and scopes by organization.
4. Never log PII (emails, names, tokens) — log stable IDs. The server logger
   redacts as a backstop, not a license ([architecture.md](./architecture.md)).
5. Prefer the Drizzle query builder over raw SQL.

## Tenancy — the #1 invariant

Multi-tenancy **is implemented**. Every domain table carries
`organizationId NOT NULL`, enforced uniformly in `src/data-access/`.
Organization is the tenant boundary; facilities are org-owned and facility
context scopes workflows *within* an org.

- **`organizationId` is always stamped server-side from the session's active
  organization — never accepted from client input and never present in a Zod
  form/payload schema.** Adding it to a schema is the default mistake.
- Guards and helpers: `requireOrgScope`, `assertSameOrg`, `requireOrgFacility`
  (`src/data-access/utils.ts`); `requireOrgContext`, `requireOrgRole`,
  `requirePlatformAdmin` (`src/lib/auth/server.ts`). Full guard surface —
  including `requireAuth` / `requireVerifiedAuth` / `requireAdmin` /
  `requireAdminAction` — is documented in [auth.md](./auth.md).
- **Platform Admins bypass org-membership checks entirely** (`requireOrgRole`
  returns early when `ctx.isPlatformAdmin`). Org isolation is policy toward other
  organizations, not toward the platform — the platform-admin path is not a leak.
- The org column is deliberately denormalized so the enforcement point is a
  uniform, greppable `WHERE organizationId = ctx.organizationId`. **New data-access
  functions must follow that uniform pattern, not derive org through a join
  chain** — that missed-join leak class has already occurred once
  (`getSupplierOptions`). See [ADR 0010](./adr/0010-shared-schema-org-column-tenancy.md)
  and [organization.md](./organization.md).
- `assertSameOrg` callers inside a transaction MUST pass their `tx` as
  `executor`, or the pool starves under parallel load.
- Coverage: `tests/e2e/org-isolation.spec.ts`,
  `tests/e2e/organization-settings.spec.ts`.

### Deliberate bearer-capability exception

The external verifier download at
`/api/ghg-statement-reports/[reportId]?token=…` is intentionally reachable
without a noma session. It is authorized by possession of a random per-report
token, not by making the private document public:

- only the token's SHA-256 digest is stored on
  `certifier_ghg_statement_reports`; issuing a new link rotates the digest and
  revokes the previous link;
- lookup by report id crosses organizations only in
  `getVerifierReportDocument`, marked with the required
  `// org-scope-ok: verifier capability-token lookup intentionally crosses organizations.`
  comment;
- token comparison is timing-safe, all capability failures return 404, and a
  valid request gets only a short-lived signed redirect to the private object;
- the response suppresses caching and referrer propagation, and verifier URLs
  require HTTPS outside test/localhost.

This seam exists for a verifier who has no account. It does not relax
authentication for the Certification workspace, normal `/api/documents/[id]`
reads, or any other data-access function. Never log or persist the plaintext
query token; URL redaction uses `src/lib/certification/report-url.ts`.

## Server-Action Error Handling

Raw Drizzle/Postgres error text (SQL plus bound parameter values) must never
reach the client — bound values are arbitrary user-entered data and can
themselves be PII. `fn/` catch blocks route unexpected errors through
`toLoggedActionError` (`src/fn/action-errors.ts`): the real error is logged
server-side, and the client only ever receives a `SafeError`, a Zod validation
message, or a generic fallback. `sanitizeErrorMessage` (`src/lib/log`) redacts
everything from a query's `params:` marker onward before logging, so bound values
never land in server logs either — only the parameterized SQL shape.

Mass-input schemas use the shared caps in `src/schemas/helpers.ts`
(`MASS_INPUT_MAX_*`) so overflows are rejected by Zod before surfacing as raw DB
errors; integer/count fields use `PG_INTEGER_MAX` where they map to Postgres
integer columns.

## Environment Variables

**App environment list: the `envSchema` object in `src/config/env.ts`.**
The logger validates `LOG_LEVEL` locally; standalone Isometric scripts and health
checks validate their credential pair and environment in `src/lib/isometric/client-env.ts`. Templates:
`.env.local.tpl` (local 1Password item) and `.env.tpl` (staging item → Vercel
sync). The app refuses to boot on an invalid or missing required var.

**One-off commands against an environment.** Use `pnpm env:run` to run a command
with the selected 1Password item's environment. It uses the same template
filtering as the sync commands and stops on missing required fields. Missing
optional fields warn and stay unset. Names declared in the template, including
skipped fields, are removed from the inherited shell environment. Commands that
load `.env.local` themselves can still fill unset names. Staging and prod runs
list those names before running; their values are never printed.
1Password asks for approval on the Mac. Use `--1p-env=local`, `staging`, or
`prod`; production also requires `--allow-production` because commands can
change live data. Staging one-off runs use `NODE_ENV=development` like local
because staging holds test data, including the one-off
`feedstock:recalculate --include-sent` rebuild. Prod runs force
`NODE_ENV=production` so production guards apply. Local runs default to
`NODE_ENV=development` when the shell sets none.

```bash
pnpm env:run --1p-env=staging -- pnpm -s feedstock:recalculate --dry-run
```

`env:run` passes only names in `.env.tpl`, so for staging/prod it does not
provide `ADMIN_EMAIL`, `ISOMETRIC_ACCESS_TOKEN` or `ISOMETRIC_CLIENT_SECRET`.
Only `reset-seed-staging` loads admin and registry credentials for bootstrap.
Plain deployments choose their first Platform Admin at `/setup`; organization
Admins configure registry credentials in the app.

Non-obvious semantics only:

- **`MCP_ENABLED`**: `true` or `false`, default `false`. When off, MCP and
  its protected-resource discovery return 404 before admission.
- **`STOCK_ADJUSTMENTS_ENABLED`**: `true` or `false`, default `false`. When off,
  lost mass, stock counts and lost mass edits/deletes are refused; reads remain.
- **`MULTI_BIN_RUNS_ENABLED`**: `true` or `false`, default `false`. When off, a
  run takes one source bin; older runs may keep or reduce their saved bins.
- The three switches above share validation in `src/config/feature-switches.ts`,
  read off in browser bundles, and are set `true` locally and in CI. The features
  are not ready yet (they lack testing and concept work), so staging and
  production leave them unset; see [open questions](./open-questions.md#unfinished-features-behind-env-switches).

- **`CRON_SECRET`** — at least 32 characters; required for `NODE_ENV=production`
  builds and runtimes, including staging, except hermetic CI. Optional in
  development/test. The daily Vercel crons call `/api/cron/purge-api-records` at 03:00 UTC
  and `/api/cron/sweep-document-uploads` at 03:15 UTC with a bearer secret, compared in
  constant time. An unconfigured route returns 503; invalid credentials return
  an empty 401. The purge removes expired idempotency records and buckets idle for a day.
  The sweep expires abandoned uploads, retires old failed rows and drains queued
  object deletions. Both use bounded batches and log counts only. It lives in all three
  1Password items (local, staging, production); `pnpm env:vercel` syncs the
  staging and production values to Vercel Preview and Production.
  [Vercel invokes cron jobs only on Production deployments](https://vercel.com/docs/cron-jobs/quickstart),
  so neither runs on staging (Preview). Only the app project reads this repo's
  cron configuration. Staging's idempotency claim path
  deletes expired records lazily when their keys are reused; idle rate-limit
  buckets have no scheduled staging cleanup.
- **`API_WRITES_DISABLED`** — `true` or `false`, defaults to `false`. API write
  guards return retryable 503 while enabled, including for dry runs. MCP returns
  an `isError` tool result with code `api_writes_disabled`; reads keep working.
  Organization API access defaults to enabled and only Platform Admins
  can toggle it at `/platform/organizations`; disabled organizations receive
  403 `api_access_disabled` on API requests. This does not revoke their keys.
- **`API_FUZZ_DISABLE_RATE_LIMIT`**: `true` or `false`, defaults to `false`.
  Skips API token buckets for the production-bundle Schemathesis harness.
  Env validation refuses `true` unless `NOMA_HERMETIC_CI=true`, `CI` is truthy,
  and the app URL is HTTP(S) loopback. This CI-only setting never belongs in
  deployment environments. Authentication, scopes, and `API_WRITES_DISABLED`
  still apply. Local reproduction: [testing.md](./testing.md#api-schema-fuzzing).
- **Both-or-neither pairs** (`superRefine`): `RESEND_API_KEY` +
  `RESEND_FROM_EMAIL`; `ISOMETRIC_ACCESS_TOKEN` + `ISOMETRIC_CLIENT_SECRET`
  (seed/CI-only, not runtime app credentials).
- **`RESEND_REPLY_TO`** — optional email address in the schema, the default for every
  transactional email. Real production boot requires `RESEND_API_KEY`,
  `RESEND_FROM_EMAIL` and `RESEND_REPLY_TO`; one error names missing variables.
  Development/test and hermetic CI may omit them; see [mail setup](./mail-setup.md).
- **`WALKTHROUGH_TO`**: optional validated inbox for public walkthrough requests;
  blank is unset, and the endpoint returns 503 when mail is unconfigured.
- **`CREDENTIALS_ENCRYPTION_KEY`** — a hard boot requirement in production (see
  Hermetic-CI exception below). Server-only 32-byte hex/base64 key.
- **`BETTER_AUTH_SECRET`** and **`STORAGE_SIGNING_SECRET`** — min length 32. In
  dev/test the local-fs provider falls back to an **ephemeral random signing
  secret** with a warning, so locally-signed URLs silently break across restarts.
- **`STORAGE_PREFIX`** — path-traversal validator: no leading `/`, no `//`, no
  `..` or `.` segments, no trailing `/`, restricted charset.
- **`STORAGE_ENDPOINT`** — DigitalOcean Spaces regions require it; env parse
  fails closed rather than minting phantom `amazonaws.com` URLs. See
  [storage.md](./storage.md).
- **`ISOMETRIC_ENVIRONMENT`** — `sandbox` (default) or `production`. Selects the
  registry base URL AND gates the durability measurement-sample POSTs, so it must
  be set explicitly in production; `envSchema` rejects an unset value there rather
  than inheriting the sandbox default. Targeting the sandbox is the opt-in.
- **`GEO_PROVIDER`** — `ors` default, `stub` = hermetic test fixtures. See
  [ADR 0009](./adr/0009-provider-agnostic-server-proxied-geo.md).

### OAuth provider and client controls

| Variable | Values and default | Validation and production gate |
|---|---|---|
| `OAUTH_PROVIDER_ENABLED` | `true` or `false`; default `false` | When on in production, `NEXT_PUBLIC_APP_URL` must equal an HTTPS origin with no path, query or trailing slash. Only hermetic CI skips this origin gate. |
| `OAUTH_CIMD_CLIENT_IDS` | Comma-separated exact HTTPS metadata URLs; default empty (no CIMD) | Every environment requires a path and public DNS host, with no IP literal, local/special hostname, credentials, port, query or fragment. Production keeps the same validation. |

[Env gates](../src/config/oauth-env-validation.ts) and
[provider wiring](../src/lib/auth/oauth-provider.ts) fail closed. The flag is on for
staging ([tested clients](./api.md#connecting-claude-and-chatgpt)).
Production OAuth starts only after the production domain split: the issuer and
both audiences embed the app host, so moving hosts invalidates connections.
Never copy a staging issuer into production.

[CIMD](../src/lib/auth/oauth-cimd.ts) matches the complete `client_id` URL against
`OAUTH_CIMD_CLIENT_IDS`, including persisted-client resolution. A trusted host
alone grants nothing. Its [fetch transport](../src/lib/auth/oauth-cimd-transport.ts)
refuses private/special DNS addresses and redirects, bounds response size and
time, and pins the checked public address. Dynamic registration stays off.
Server-side preregistration requires the live Platform Admin create privilege;
HTTP client-management endpoints remain closed. See [auth](./auth.md#oauth-connections).

To disable a client, an authorized operator sets `oauth_clients.disabled` to
true. This blocks API resolution and the plugin's token path. A concurrent CIMD
refetch can overwrite it, so re-check after a minute. Remove its exact identity
from `OAUTH_CIMD_CLIENT_IDS` and redeploy to prevent later discovery. Removing an
id alone does not revoke stored tokens: existing access tokens can live out
their hour. Keep the client disabled, or revoke its generations when immediate
revocation is required. Do not log tokens or raw metadata containing secrets.

The [pnpm patch](../patches/@better-auth__oauth-provider@1.7.10.patch) makes
`invalidateRefreshFamily` refuse rather than delete tokens across organizations
and resources. Re-check the patch on **every Better Auth upgrade**, together
with the refresh race and endpoint-lockdown suites in [testing](./testing.md#oauth-suites).
The application hook owns reuse and revocation; the patch is its backstop.

### Variables read outside envSchema

Read directly from `process.env`, **not** validated by `env.ts`:

- `FONTS_S3_ACCESS_KEY_ID` and `FONTS_S3_SECRET_ACCESS_KEY`: build-only credentials
  for fetching licensed fonts. Optional `FONTS_S3_ENDPOINT`, `FONTS_S3_REGION`,
  `FONTS_S3_BUCKET` and `FONTS_S3_PREFIX` override the private object location.
  These are read by `scripts/fetch-fonts.mjs`; missing credentials use system
  fallback fonts. The key is in the three 1Password items like other secrets;
  `pnpm env:vercel` syncs only the app project. The marketing site's environment
  lives in its separate Vercel project. Its private repo commits the fonts,
  so that project needs no `FONTS_S3_*` credentials. See [Fonts](./design-system.md#fonts).

- `NEXT_PUBLIC_SHOT_MODE` — `next.config.ts` and
  `src/components/navigation/sidebar-content.tsx`. Only the literal `true` counts and it is ignored when
  `NODE_ENV=production`. Hides the sidebar account text and the dev indicator for PR screenshots
  (the PR screenshots section of `docs/testing.md`). Never put it in a 1Password item or a deployment.
- `LOG_LEVEL` — validated in `src/lib/log/index.ts`: `trace`, `debug`, `info`,
  `warn`, `error`, `fatal`, or `silent`. Unset/blank defaults to `info` in
  production and `debug` otherwise; invalid values are rejected.
- `NOMA_HERMETIC_CI` — the literal `"true"` marks only the production-bundle
  builds in `ci.yml` and the hermetic PR Playwright workflow. Live sandbox
  workflows and deployments must not set it.
- `NOMA_TURBOPACK_BUILD_CACHE` — the literal `"true"` enables Next's
  experimental production compiler cache only for pull-request builds. It is a
  performance switch, not a security-gate exception; base-branch, local, live,
  and deployed builds leave it unset or false.
- `ADMIN_PASSWORD` — consumed only by the admin-bootstrap CLI
  (`src/lib/cli/ensure-admin.ts`) and, locally, by the opt-in form capture
  fixture (`tests/visual/form-capture-fixture.ts`), which reads it from
  `.env.local` to sign in; never by the running app.
- `ALLOW_DEV_BOOTSTRAP` carries the literal `"1"` and has two separate
  meanings, both CLI-only. In `src/lib/cli/ensure-admin-core.ts` it permits the
  destructive development bootstrap against a non-local database. In
  `src/lib/cli/org-context.ts` it permits the CLI org-context seam (the seed
  calling real server actions without a session) to run under
  `NODE_ENV=production`. Both refuse without it; the shared literals live in
  `src/config/bootstrap.ts`. Only the manually confirmed `reset-seed-staging` job sets
  it. The admin CLI always refuses `NODE_ENV=production`, including with this override.
- `DB_RESET_ALLOW_REMOTE`: consumed only by the database-reset CLI. Only the
  literal string `"true"` overrides the [local database target rule](./database.md#local-database-targets);
  the manually confirmed staging and production reset jobs load it from their
  matching 1Password item.
- `VERCEL` and `VERCEL_REGION` — platform-injected, read by `src/db/index.ts`
  to register the pool with Fluid Compute lifecycle hooks and to tag pool
  telemetry with the compute region. `VERCEL` also controls whether
  `src/lib/api/client-ip.ts:clientIpBucketKey` trusts forwarded IP headers.
  Absent locally; never set by hand.
- `DISABLE_RATE_LIMIT` — only the literal string `"true"` disables auth rate
  limits in development/test, or in a CI production build that serves a loopback origin
  (`src/lib/auth/rate-limit-policy.ts`). Production deployments always keep
  auth limits on. A typo fails safe; E2E fixtures depend on that exact literal
  ([testing.md](./testing.md)). API guards reuse this flag but ignore it
  in production. Their PostgreSQL token buckets charge pre-auth IPs (hashed,
  never stored raw), credentials and organizations before business transactions,
  including failures and dry runs. Forwarded IP headers are trusted only on Vercel.
- `ISOMETRIC_DEMO_PROJECT_ID` — CI/staging smoke-test target.

Both `ADMIN_PASSWORD` and `ISOMETRIC_DEMO_PROJECT_ID` **are** pulled locally via
`.env.local.tpl`; they are absent from the deployment-facing `.env.tpl` only and
belong only in local/CI or seeded-staging configuration.

### Hermetic-CI exception on the production fail-closed gates

The production gates — `GEO_PROVIDER=stub`, unset `ISOMETRIC_ENVIRONMENT`,
missing `CREDENTIALS_ENCRYPTION_KEY`, `CRON_SECRET` or the Resend trio, and
non-`s3-compatible` storage — are skipped only for a **hermetic CI build**: `NOMA_HERMETIC_CI=true`, `CI` truthy,
and an HTTP(S) loopback `NEXT_PUBLIC_APP_URL` (ci.yml and e2e.yml compile
production bundles against localhost with placeholder config on purpose).
Live E2E does not set the marker because it loads sandbox credentials and makes
external calls. Any unmarked build or runtime keeps every gate armed.

### The three environment items intentionally differ

The `local`, `staging`, and `production` 1Password items are **not** copies of
each other. `local` has its own `DATABASE_URL` (Docker Postgres),
`NEXT_PUBLIC_APP_URL` (`localhost:3100`), dev admin credentials, and test
toggles.

**The `op` CLI needs interactive desktop approval — a sandboxed shell cannot
reproduce 1Password auth.** Ask the user to run `op` commands themselves
(`! op …`) rather than diagnosing around a sign-in you can't perform. Before
debugging any env/auth issue, state your assumptions about local vs. deployed
config and confirm them against the right item.

## Secrets Management

Secrets live in **1Password** (vault `Environment Variables`), never in the repo.
One item per environment — `noma-dmrv env {local,staging,production}` — with
fields named exactly like the env vars. Three consumers:

- **Local dev** — `pnpm env:local` (`scripts/env-local-inject.ts`) injects
  `.env.local.tpl` into the gitignored `.env.local` via `op inject`.
- **Vercel** — `pnpm env:vercel` (`scripts/sync-env-to-vercel.ts`) pushes the
  production item to Vercel Production and staging to Vercel Preview. Vercel
  Development is not synced.
- **GitHub Actions** — `e2e-live.yml`, `isometric-health.yml`,
  `storage-health.yml`, `backups.yml` and `migrate.yml` resolve `op://` references via
  `1password/load-secrets-action`, authenticating with the single repo secret
  **`OP_SERVICE_ACCOUNT_TOKEN`** (read-only Service Account scoped to that
  vault). `CLAUDE_CODE_OAUTH_TOKEN` is the only other repo secret. Plain
  `e2e.yml` uses no 1Password secrets at all. `isometric-health.yml` loads its
  secrets unconditionally and fails closed when the token or a required vault
  field is missing — a health check that skips its own credentials reports green
  while the registry is unreachable. `e2e-live.yml`, `backups.yml` and `migrate.yml` also load
  unconditionally and fail on a missing token. `storage-health.yml` is the only
  workflow that still gates on `OP_SERVICE_ACCOUNT_TOKEN != ''` and skips
  cleanly without it.

Notes:

- Nightly backups and pre-reset dumps use the separate `noma-dmrv backups` item
  in the same vault for the destination Spaces credentials. It currently copies
  the production storage key (backups live in the `maji` Space for now), so
  rotate both together. `pnpm env:check` does not check that item
  ([database.md](./database.md#backups-and-restore)).
- Rotating a secret = edit the 1Password item. No GitHub or Vercel change needed.
- Vercel Production/Preview secrets sync as sensitive; `NEXT_PUBLIC_*` as
  non-sensitive. Local `vercel build --target=preview` cannot reconstruct
  sensitive values — use local env injection for local builds.
- `ADMIN_EMAIL` and `ADMIN_PASSWORD` live in the local and staging items (local
  dev and `reset-seed-staging`); `ISOMETRIC_ACCESS_TOKEN` and
  `ISOMETRIC_CLIENT_SECRET` only in the staging item. All four sit outside
  `.env.tpl`, so they are not synced to Vercel.
  Copies left in the production item can be removed; env sync reports them as
  untracked there. Sync never deletes, so older Vercel copies stay until removed
  by hand.
- **Optional vars may be missing from an item.** Both sync scripts skip template
  refs with no matching field (per-var warning) and abort only on a missing
  **required** field (`REQUIRED_LOCAL_VARS` / `REQUIRED_DEPLOYED_VARS` in
  `scripts/env-tpl-utils.ts`). `pnpm env:check` reports the same split.
  It also cross-checks workflow `op://` references against each item.
- `load-secrets-action` **fails the step** when a referenced `op://` field does
  not exist — it does not skip. Add the field before the workflow runs.
- The `op` CLI that `load-secrets-action` installs is pinned through its
  `version` input, read from the workflow-level `OP_CLI_VERSION` env in each of
  the five workflows above. Bump it in all five together, to a release listed at
  <https://app-updates.agilebits.com/product_history/CLI2>.
- Never put real keys in code, comments, or docs — use `<REDACTED_API_KEY>` in
  examples. If a key leaks: rotate it in 1Password immediately, then scrub git
  history with `git-filter-repo`.

### Per-organization Isometric credentials

Runtime registry credentials are stored per organization in
`certifier_credentials`, encrypted at rest with AES-256-GCM using
`CREDENTIALS_ENCRYPTION_KEY`. Only masked status (configured, access-token last
four, update time) may cross a server-action boundary. Each organization's Admins manage these write-only values themselves from the organization admin
area, with Platform Admins as an override
(`assertCanManageOrgCredentials`, `src/data-access/certifier-credentials.ts`; see
[auth.md](./auth.md)). Certification readiness
and live submission **fail closed** when the active organization has no
credential row. Keep the same key while stored rows exist — rotating it requires
re-encrypting or replacing every organization's credentials.

Normal registry callers pass their trusted `OrgContext` to
`resolveIsometricClient(ctx)` in `src/data-access/certifier-credentials.ts`.
Both the resolver and decrypted getter enforce `requireOrgScope`; the query
filters on that context's organization and the Isometric provider. There is no
exported bare-id credential getter or organization factory in the HTTP library.
The narrow `verifyIsometricCredentialsForOrganization` seam
checks Platform Admin authority before reading a selected organization's
credentials and carries an `// org-scope-ok:` waiver. Neither client nor
plaintext secrets may cross a server-action boundary.

`ISOMETRIC_ACCESS_TOKEN` / `ISOMETRIC_CLIENT_SECRET` are seed/CI-only:
`db:ensure-admin` seeds the default organization's encrypted row when all three
values are present, and `isometric-health.yml` uses its dedicated pair through
`getIsometricClientFromEnv` (no app database, no encryption key by design). See
[isometric/README.md](./isometric/README.md).

### Database dispatch actions (`migrate.yml`)

Pushes to `main` run `migrate-production`, which loads `DATABASE_URL` and
`DATABASE_CA_CERT` from the production 1Password item. The CA PEM is required
for verified TLS to managed Postgres and must exist in that item before the
production migration or reset jobs run. Everything destructive is
a manual `workflow_dispatch` with a typed confirmation phrase:

| action | confirmation |
| --- | --- |
| `reset-seed-staging` | `RESET AND SEED STAGING` |
| `reset-empty-staging` | `RESET STAGING (EMPTY)` |
| `reset-production` | `RESET PRODUCTION` + `authorized` checkbox |

`reset-production` wipes production and is the most dangerous operation in the
repo — it requires the explicit `authorized` approval checkbox in addition to the
phrase.

### First Platform Admin

A plain database has no users or organizations. The first visitor opens `/setup`,
chooses an email and password, and signs in as a verified Platform Admin at
`/platform/organizations`. `createFirstPlatformAdmin` holds a transaction-scoped
Postgres advisory lock and rechecks that no user exists before inserting the user
and credential together. Once any user exists, further setup attempts are refused.
Public signup stays disabled. This one-time pre-organization seam deliberately
has no session or organization guard.

`ADMIN_EMAIL` and `ADMIN_PASSWORD` bootstrap only local development, CI and seeded
staging. `db:ensure-admin` refuses production and points to `/setup`.
`reset-empty-staging` and `reset-production` run `db:reset:plain`, then verify the
schema, leaving first-run setup to the next visitor. They load no admin or registry
secrets. The production reset retains its confirmation phrase and approval checkbox.

The manually confirmed `reset-seed-staging` job loads the Isometric trio from
the staging item. The Mafinga seed stores the organization credentials and, when
the repository variable `ISOMETRIC_DEMO_FACILITY_ID` holds the Certify `fcl_`
ID, maps its facility to the visible project through the same server actions
the Settings UI uses. Without that variable the mapping is finished by hand in
Certification Settings. The seed only reads registry catalogues and templates;
it creates no registry business records. `reset-empty-staging` leaves no users, organizations or registry credentials.

After a `reset-seed-staging` run, check by hand that the registry connection
works, because the scheduled live checks use their own credentials and seed
their own mapping:

1. Settings, Registry says Connected.
2. The Mafinga facility is mapped to the sandbox project and a Removal template.
3. `/removals` opens without redirecting to Settings, Registry.

## Invitation account setup

The invited mailbox sets the first password through an emailed reset token.
Invitation bootstrap creates an unverified user without a credential or session.
See [Invitations in auth.md](./auth.md#invitations) for pending retries and mail cooldown policy.
Only setting the first password through the emailed link confirms the email,
in the same transaction as credential creation. Resetting an existing credential
leaves email verification unchanged. Sign-in and invitation acceptance require
verified email. Existing confirmed invitees sign in normally.

Invitation lists are Admin only in the application's data-access layer. The
organization plugin's invitation-list and full-organization endpoints are
server-only; their HTTP routes return Forbidden for Members and Admins.

## Account changes

- Changing the email in Profile needs the current password (Better Auth `verifyPassword`), a session under 24 hours old and the per-user rate limit. The HTTP `/change-email` endpoint refuses browser calls, so the Profile action is the only way in.
- A successful password change or reset disconnects the person's connected apps in every organization: each OAuth grant is revoked like any other application revocation (see `docs/auth.md`). A Profile change sweeps again after other sessions are signed out. API keys keep working; the password-changed email lists the active ones (names and dates) with the Settings, Developers address.

## Operational Defaults

- Better Auth rate limits are on by default, stricter for auth-sensitive
  endpoints.
- DB pool limits are centralized in `src/db/pool-config.ts` (`resolveAppPoolConfig`), applied by `src/db/index.ts`, and configurable via env.

## Dependency Supply Chain

- **Release-age cooldown** — `minimumReleaseAge` in `pnpm-workspace.yaml` makes
  the resolver ignore freshly published versions, so `pnpm update`/`install`
  cannot pick up a just-compromised release. Use a per-package
  `minimumReleaseAgeExclude` entry if a security patch is younger than the
  cooldown; never lower the global setting.
- **Build-script gating** — `allowBuilds` in `pnpm-workspace.yaml` allowlists the
  only packages permitted to run install scripts.
- **One pnpm version**: `packageManager` in `package.json` pins pnpm for local
  installs, every `pnpm/action-setup` step and the app Vercel project
  (its build logs show "Detected … from package.json#packageManager").
  Use a release pnpm will install: Vercel's
  install refused 11.13.0 as "a broken release". Overrides belong in
  `pnpm-workspace.yaml`, the only place pnpm 11 reads them.
- **Dependabot (security-only)** — `.github/dependabot.yml` sets
  `open-pull-requests-limit: 0` for the app (`/`), disabling routine version
  bumps; only security-fix PRs open.
  Severity filtering lives in repo Settings → Advanced Security auto-triage
  rules. The one per-package rule in `dependabot.yml` ignores `maplibre-gl`
  major versions, which break the map worker under Turbopack; see
  [`maps/maplibre-v6`](./open-questions-toolchain.md#maplibre-gl-v6-upgrade-mapsmaplibre-v6-opened-2026-10-02).
  A security fix that exists only in a new major is never merged on green CI
  alone: read the changelog and check a Vercel preview first (push a
  `[preview]` commit, see [architecture.md](./architecture.md#vercel-builds)).


## API write audit

The API audit row contract is defined in [Activity events](./database.md#activity-events).
Allowlisted values are internal to `activity_events.changes`, retained forever.
Notes, reasons and file names are never stored as activity values. Linked
records store IDs only and resolve current labels in org-scoped reads.
Stored idempotency outcome schema v2 includes value-free effect metadata;
older outcomes answer `replay_unavailable` without a compatibility mapper.
