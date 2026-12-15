---
name: codex-implementation
description: Ask Codex CLI (gpt-6.3-astra at high reasoning effort, low for easy mechanical changes) to implement scoped code changes in the current repository, then have Claude inspect the resulting diff and verification. This is how the Codex model is invoked for implementation work. Use when the shared model policy (`~/.claude/model-selection.md`) routes implementation to Codex, which by default covers non-UI work.
---

Delegate a **bounded** implementation task to the Codex CLI (gpt-6.3-astra at `high` reasoning, explicitly selected below), then bring the diff
back for Claude to review and verify. Claude remains responsible for scoping the task,
reviewing the diff, running or checking verification, and explaining the final result. Do not
let Codex commit, push, deploy, or edit global config. Codex output is **evidence, not
authority**.

## Safety preamble

Every Codex prompt this skill writes opens with the text of `codex-safety-preamble.md`, the file beside this skill's folder (in noma-dmrv: `.agents/skills/codex-safety-preamble.md`); the review target or task follows it. Write the task part to `$ARTIFACT_DIR/task.md` with the Write tool, then join the two into `$PROMPT`:

```bash
PREAMBLE="<this skill's folder>/../codex-safety-preamble.md"
[ -s "$PREAMBLE" ] || { echo "missing Codex safety preamble: $PREAMBLE" >&2; exit 1; }
cat "$PREAMBLE" "$ARTIFACT_DIR/task.md" > "$PROMPT" || exit 1
```

When a command below runs in the background (`codex exec` or a stdin-fed `codex review`), pass the prompt file as stdin (`- < prompt.md`); without it the process waits on "Reading additional input from stdin" and hangs.

## Shared invocation rules

- Locate the binary with the PATH-then-pnpm fallback and always call it via `"$CODEX"`:
  ```bash
  CODEX="$(command -v codex || echo "$HOME/Library/pnpm/bin/codex")"
  ```
  Both `~/.local/bin/codex` (standalone, first on PATH) and the pnpm global must be
  a codex-cli that knows gpt-6.3-astra (0.177.3 works; 0.169.0 does not).
- If the CLI reports `"requires a newer version of Codex"` or `"model is not supported"`,
  upgrade with `codex update` (standalone) and `pnpm add -g @openai/codex@<latest version>`
  (pnpm may hold back the newest release unless you name it), then retry.
- Codex runs can exceed the Bash tool's 10-minute timeout. Either pass an explicit longer
  `timeout` to the Bash tool, or start the command with `run_in_background` and read `$REPORT`
  when its exit notification arrives. The notification is the signal; leave the run alone until then.
- If `codex` is not installed or the command fails, report the error and offer to do the
  implementation directly with Claude.
- Codex output is evidence. Inspect the diff and verify before telling the user it's done.

## Workflow

1. **Pin current state** — `git status --short`. Note any user changes already present so
   they can be preserved and distinguished from Codex's edits.
2. **Define scope** — the files/behavior to change, files to avoid, constraints, and the
   verification commands. Keep it bounded; split multi-part work into separate Codex runs or
   ask the user which scope to do first.
3. **Set up the artifact directory:**
   ```bash
   ARTIFACT_DIR="$(mktemp -d "${TMPDIR:-/tmp}/codex-implementation.XXXXXX")"
   REPORT="$ARTIFACT_DIR/report.md"
   PROMPT="$ARTIFACT_DIR/prompt.md"
   ```
   Write the self-contained task part to `$ARTIFACT_DIR/task.md`, then run the join under Safety preamble to create `$PROMPT`.
4. **Run with repo write access:**
   ```bash
   "$CODEX" exec \
     -m gpt-6.3-astra -c 'model_reasoning_effort="high"' \
     -C "$PWD" \
     --add-dir "$ARTIFACT_DIR" \
     -s workspace-write \
     -o "$REPORT" \
     "$(cat "$PROMPT")"
   ```
   Effort: `high` is the default. Swap in `-c 'model_reasoning_effort="low"'` only for an easy
   mechanical change that touches no security, auth, tenancy, money or data code.
   Use `-s workspace-write` by default. Use `-s danger-full-access` only when the task truly
   needs machine-level access (app launch, simulators, package-manager global state).
5. **Inspect** `git status` and `git diff` after Codex exits.
6. **Verify yourself** with the cheapest reliable checks: `pnpm verify:static`,
   focused tests. Never trust the exit code of `cmd | tail` (pipefail gotcha) — a masked
   failure can look green.
7. **Report** what Codex changed, what Claude verified, and remaining risks.

## Prompt requirements — tell Codex

- Exact goal + acceptance criteria.
- Smallest diff that fixes the case the brief names, with the repo's standing rules still met (org scoping, locks). Extra guards, fallbacks and checks for states the brief does not name go in the report as suggestions, unbuilt.
- Repo path and branch context.
- Which existing patterns/files/tests to inspect first.
- Files/behavior that must NOT change; preserve unrelated user changes.
- Must not commit, push, deploy, or edit global config.
- Which verification commands to run (or why any were skipped).
- Write a concise final report: files changed, verification results, unresolved questions.

## Repo-specific constraints to inject into every prompt

- **pnpm only** — never npm/yarn.
- Respect the **layered architecture** (components → hooks → fn → data-access → db). Server
  Action files in `fn/` have `"use server"` + Zod validation; non-action helpers there (e.g.
  `with-action.ts`, `*-core.ts`) must NOT carry the directive. Normal `data-access/` functions
  call an auth guard and filter on `organizationId`; keep explicit `// org-scope-ok:` seams.
- **Never read or edit `.env*` files** (sole exception: the codex-computer-use sign-in flow
  reads `ADMIN_EMAIL`/`ADMIN_PASSWORD` from `.env.local` — that skill covers it); never log
  PII (log IDs, not emails/names).
- **kebab-case** file names; **no file may exceed 1000 lines**.
- **Never touch `staging`/`main`** or create commits.

## Example Prompt

Write this task part to `$ARTIFACT_DIR/task.md`, then run the join under Safety preamble to create `$PROMPT`.

```text
Repository: <task worktree from scripts/worktree.sh new, never the main checkout> (branch: <current>)
Artifact directory: <ARTIFACT_DIR> (write your report to report.md here)

Goal: <one-sentence goal>.

Acceptance criteria:
- <observable behavior 1>
- <observable behavior 2>

Constraints:
- pnpm only; follow the layered architecture (components → hooks → fn → data-access → db).
- Server Action files in fn/ use "use server" + Zod; non-action helpers (with-action.ts, *-core.ts) must not; normal data-access functions call an auth guard and keep org-scope-ok seams.
- Do not read or edit .env* files; do not log PII; kebab-case files; no file over 1000 lines.
- Do not commit, push, deploy, edit global config, or touch staging/main.
- Follow existing patterns in <reference files>; do not change <files to avoid>.

Verification: run `pnpm verify:static`; run <focused test> if relevant.

Report format: files changed, verification results, and any unresolved questions.
```

## Review After Codex

- Always inspect the diff before telling the user it's done.
- Revert only Codex-created mistakes, and only when you're sure they aren't user changes.
- If Codex leaves the repo worse or touches unrelated files, **stop and report** with a diff
  summary rather than papering over it.
