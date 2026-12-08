# Code Style

Conventions for writing code in noma-dmrv: naming, the auth/org-scoping seam, React
Compiler rules, and the local gates to run before committing. Read this before writing
code. Topic-owning docs are linked inline — follow the link rather than trusting a
paraphrase here.

Related: [architecture.md](./architecture.md) (layers, `ActionResult`) ·
[design-system.md](./design-system.md) (tokens, page shell, a11y) ·
[forms.md](./forms.md) (form/schema patterns) · [database.md](./database.md) (schema
conventions) · [testing.md](./testing.md) (E2E) · [../TEMPLATE_USAGE.md](../TEMPLATE_USAGE.md)
(worked CRUD example).

## Naming & files

- All files **kebab-case** — `item-form.tsx`, `use-items.ts`.
- Component exports are **PascalCase**; hook and plain-function exports are **camelCase**.
- **1000-line cap** per file, enforced as an ESLint `max-lines` **error**, so an oversized
  file fails `pnpm lint` and CI. Exempt and never to be "fixed" by splitting: `src/lib/isometric/generated/**` and
  `src/db/seed-data.ts` (see `eslint.config.mjs`). The generated OpenAPI snapshot `openapi/v1.json` is also
  exempt (Kenji, 2026-10-12): it is pretty-printed at a 1000-character line width and grows with the contract.
- Feature folders under `src/components/<feature>/` are **flat** with a barrel `index.ts`
  — no `components/` / `dialogs/` / `hooks/` subfolders, even for large features
  (`src/components/credit-batches/` is the reference).
- UI primitives live under lowercase `@/components/ui/*`.
- **Colocated unit tests:** `*.test.ts` / `*.test.tsx` sit beside the code they test under
  `src/` (vitest, `environment: "node"`, see `vitest.config.ts`). Add one by default for
  schemas and pure logic — E2E is not a substitute.

DOM and portal component tests: see [testing.md](./testing.md).

## Auth & org scoping — the most violated convention here

Three distinct seams; do not collapse them.

1. `requireAuth()` (`@/lib/auth/server`) guards **routes only**, once, in
   `src/app/(app)/layout.tsx`. Never call it in `data-access/`.
2. `fn/` calls `requireOrgContext()` (`@/lib/auth/server`) to obtain `ctx: OrgContext`.
3. `data-access/` receives `ctx` as its **first parameter** and calls `requireOrgScope(ctx)`
   — it never derives auth itself. Cross-entity writes also use `assertSameOrg` /
   `requireOrgFacility`. All three live in `src/data-access/utils.ts`.

Reference: `src/fn/facilities.ts` → `src/data-access/facilities.ts`.

**Org-scoping invariant:** `pnpm check:org-scoping` statically scans `src/data-access/`,
`src/fn/`, and `src/lib/read-models/` and fails any `db`/`tx`
select/insert/update/delete chain touching a domain table
without `organizationId`. Exempt tables: users, sessions, accounts, verifications,
organizations, members, invitations, geoRouteCache. The **only** waiver is a
`// org-scope-ok: <reason>` comment — the reason text is required; a bare marker does not
match. You will trip this on queries joined off an already-scoped parent. Why:
[adr/0010-shared-schema-org-column-tenancy.md](./adr/0010-shared-schema-org-column-tenancy.md).

**Server Action boundary:** every export of a `"use server"` file is a public
action the browser can call with any arguments, so it must never accept an
`OrgContext` (or any object with `organizationId`, `orgRole` or
`isPlatformAdmin`), a raw `organizationId`/`orgId`, a `db`/`tx` handle, or a
`...args: Parameters<…>` passthrough, and it must not apply `requireOrgRole` /
`requireOrgScope` to anything but the `withAction` or `withCreate` callback's context. Put
trusted-context code in a directive-free module: `src/lib/operations/` for
migrated writes, `src/lib/read-models/` for reads, or a legacy core under
src/fn/**/*-core.ts. `pnpm check:server-action-exports` enforces this with
the TypeScript type checker and has **no** waiver: fix the export instead.
Inside `"use server"` modules, passing an `OrgContext`-taking function or class
into an `any`/`unknown`/`Function`/`object` slot, or erasing an object carrying
such methods, fails closed even for harmless uses and has no waiver.

## Style

- **TypeScript strict** — avoid `any`; prefer `z.infer<typeof schema>` over hand-written types.
- **Zod 4.** Numeric/GPS inputs go through `@/schemas/helpers` (`optionalNumber`,
  `requiredNumber`, `optionalPercent`, `gpsPairSuperRefine`, `MASS_INPUT_MAX_KG`). Never
  `valueAsNumber` — see [forms.md](./forms.md).
- **No magic numbers** — named constants at the top of the file or in `@/config`. Use
  design-system tokens, never hardcoded visual values.
- No bespoke page layouts: every routed page follows the Canonical Page Shell, and every
  empty / "select a facility" state uses `EmptyState`, never bare text →
  [design-system.md](./design-system.md).
- Sheet and read-only form structure → [forms.md](./forms.md).
- Accessibility (touch targets, contrast, ARIA) → [design-system.md](./design-system.md).
- JSONB column defaults → [database.md](./database.md).

## React (this project uses the React Compiler)

- The compiler auto-memoizes — **do not add `useMemo`, `useCallback`, or `React.memo`**
  unless profiling demands it.
- **Avoid `useEffect`** — prefer React Query, server actions, or derived state. Reach for it
  only for external-system sync, subscriptions, or imperative DOM work.
- **Readers of a mutable third-party instance start with `"use no memo"`** — a component
  that reads one from context or props (e.g. the TanStack `table` from `useReactTable`, which
  the compiler skips as an incompatible library) must opt out, and the context value carrying
  it must not be memoized, or the compiled reader caches first-render reads (#1280,
  `src/components/ui/data-table/index.tsx`).

## Guard what an operator can reach

Build and review for the states an operator reaches through the app at human speed. The operator is responsible for their data; the system stays small and predictable (Kenji, 2026-10-23 and the 2026-12-08 audit).

- A correctness finding, and any new guard, needs an **operator scenario**: who does what in the app or API, in which order, at human speed, and what then goes wrong (a wrong figure or record at Isometric, on a screen or through the API, or data exposed to another organization or the logs).
- Two people acting in the same second, or a window between two statements inside one action, has no operator scenario when the worst outcome is a refusal the user retries or a late entry that goes with the next Removal. Record it as one line in [open-questions.md](./open-questions.md#same-second-windows) when it is worth remembering, and build nothing.
- A defect the change did not introduce belongs to its own issue, which states its operator scenario or the rule it breaks.
- **Always guarded**: organization isolation, sent records staying locked, blockers that stop a wrong figure reaching the registry, secrets and PII, and migrations on existing rows. A finding that breaks one of these counts on its evidence, even when it takes two requests in the same second. Standards findings (this file, lint rules) and test findings (a test that does not prove what it claims) need no scenario.
- A fix is the smallest diff that removes the reported scenario, with every always-guarded rule still in place.

## Adding a feature

Build bottom-up through the layers ([architecture.md](./architecture.md)); the worked,
copy-pasteable walkthrough is [../TEMPLATE_USAGE.md](../TEMPLATE_USAGE.md) and the
**reference entity is `facilities`**. Two facts neither owner states:

- Entities use **flat routes under `(app)`** (`/facilities`, `/reactors`, …); the legacy
  `[projectId]` route tree was removed.
- Route params are **async** (Next.js 16).

## Before you commit

`pnpm verify:static` (every static gate CI's quality-static job runs) · `pnpm test`
(and `pnpm test:e2e` when the change has a UI flow).
