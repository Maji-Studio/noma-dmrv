---
name: codex-review
description: Ask Codex CLI (gpt-6.3-astra at high reasoning effort) for an independent code review of uncommitted changes, a branch diff, a commit, or a specific implementation. This is how the Codex model is invoked for review work. Use when the user asks for a Codex/gpt-6.3-astra review or second opinion, or when the model-selection rubric calls for an extra independent review perspective. For a review by Claude itself, use the normal review process instead.
---

Delegate a code review to the Codex CLI (gpt-6.3-astra, high reasoning, explicitly selected below) and bring the findings back for Claude to
verify before presenting them. Claude stays responsible for judging the findings — Codex's
output is **evidence, not authority**.

**Model:** gpt-6.3-astra is the only Codex model; never use a sol model. `high` is the default
effort and is required for plan reviews and for diffs that touch security, auth/tenancy, money
or data integrity. Use `-c 'model_reasoning_effort="low"'` only for a small low-risk diff, and
rerun at `high` when a `low` review looks shallow. When gpt-6.3-astra also wrote the change,
review it in a fresh session, never the one that implemented it; that review does not count as
model-independent, so implement-ticket routes security, auth, tenancy, money and data code to a
Claude implementer. Model
assignments in the project's CLAUDE.md take precedence over these defaults.

## Safety preamble

Every Codex prompt this skill writes opens with the text of `codex-safety-preamble.md`, the file beside this skill's folder (in noma-dmrv: `.agents/skills/codex-safety-preamble.md`); the review target or task follows it; in Mode B the `Target:` line comes right after the preamble. Write the task part to `$ARTIFACT_DIR/task.md` with the Write tool, then join the two into `$PROMPT`:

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
  review directly with Claude's own review process.
- Codex output is evidence. Verify important claims against the code before repeating them.

## Overproduction review lens

Codex implementations can overproduce: when requirements or access are missing, the model
may force progress by inventing behavior or coding around the gap; it may also overengineer a
small change or create more tests than the risk warrants. Every custom review prompt must ask
the reviewer to inspect the target code for these failure modes:

- **Forced implementation:** Did the code guess a product decision, external-system behavior,
  credential-dependent result, or unavailable artifact that should instead have triggered a
  question or an access request? Flag the unsupported assumption and identify what evidence or
  decision was needed.
- **Excess scope:** Does the diff implement behavior beyond the stated requirement, including
  speculative future needs or unrelated cleanup?
- **Overengineering:** Could existing project patterns or a materially smaller change satisfy
  the same requirement? Flag new abstractions, configuration, dependencies, fallback paths,
  defensive branches, and generalization only when they add concrete maintenance cost,
  duplication, or behavior risk without a current need.
- **Test inflation:** Do added tests duplicate coverage, assert implementation details, exhaust
  low-value permutations, or require disproportionate setup and maintenance? Preserve tests
  that cover meaningful behavior, regressions, security boundaries, or risky edge cases.
- **Proportionality:** Consider the implementation and its tests together. Prefer the smallest
  code and test surface that fully meets the requirement and repository standards; simplicity
  must not remove necessary correctness, security, authorization, or regression coverage.

Do not manufacture a finding merely because an alternative is shorter. Require a concrete
scope, maintenance, or correctness cost, and suggest the smallest safe simplification.

## Workflow

### 1. Identify the review target

One of: uncommitted changes (staged + unstaged + untracked), a base branch diff, a single
commit SHA, a checked-out PR, or a specific set of files. Ask the user if it's ambiguous.

### 2. Set up the artifact directory

```bash
ARTIFACT_DIR="$(mktemp -d "${TMPDIR:-/tmp}/codex-review.XXXXXX")"
REPORT="$ARTIFACT_DIR/report.md"
PROMPT="$ARTIFACT_DIR/prompt.md"
```

Write the self-contained task part to `$ARTIFACT_DIR/task.md` (template below), then run the join under Safety preamble to create `$PROMPT`.

### 3. Run `codex review`

The target flags are **mutually exclusive with a custom prompt** (re-verified on codex-cli
0.144.1 — `--uncommitted`/`--base`/`--commit` each reject `[PROMPT]`). Pick one mode:

```bash
# Mode A — default review instructions, structured target flag:
"$CODEX" -m gpt-6.3-astra -c 'model_reasoning_effort="high"' -C "$PWD" review --uncommitted > "$REPORT"    # staged + unstaged + untracked
"$CODEX" -m gpt-6.3-astra -c 'model_reasoning_effort="high"' -C "$PWD" review --base staging > "$REPORT"   # branch vs base (this repo: staging)
"$CODEX" -m gpt-6.3-astra -c 'model_reasoning_effort="high"' -C "$PWD" review --commit <sha> > "$REPORT"   # a single commit
```

```bash
# Mode B — custom instructions via stdin; NO target flag allowed. Name the review
# target in the first line after the safety preamble — codex resolves the diff itself with git:
"$CODEX" -m gpt-6.3-astra -c 'model_reasoning_effort="high"' -C "$PWD" review - < "$PROMPT" > "$REPORT"
```

Prefer Mode B whenever task-specific context matters (it usually does); use Mode A for a
plain no-context review. Mode A carries no safety preamble, so use Mode B whenever the safety rules matter (always, in auto mode).

### 4. Verify before presenting

Read `$REPORT`, then **verify each substantive finding against the actual code before
repeating it** — this is the repo's standing review-remediation rule: false positives are
common (including bogus P0s). In the user-facing response, clearly separate:

- **Confirmed issues** — Claude checked the code and agrees.
- **Unverified Codex suggestions** — reported by Codex, not yet confirmed.

If Codex found nothing substantive, say so plainly and name the exact review target and any
residual test gaps.

## Review prompt template

Write this task part to `$ARTIFACT_DIR/task.md`, then run the join under Safety preamble to create `$PROMPT`. Add task-specific context (requirements the change must meet,
risky areas, expected behavior, files Claude is unsure about) where useful. In Mode B the
first line after the safety preamble MUST name the target, e.g. `Target: the diff of this branch against the base
branch staging (git diff staging...HEAD).` or `Target: all uncommitted changes.`

```text
Target: <the exact diff to review>

Review these changes for bugs, regressions, security issues, requirement mismatches, meaningful
test gaps, and overproduction in the submitted code. Prioritize findings over summary. For
each finding include: severity, file and line reference, concrete failure mode or maintenance
cost, and the smallest safe fix direction.

Specifically audit whether the implementation forced progress through a missing requirement,
product decision, credential, external system, or unavailable artifact by guessing behavior or
coding a workaround where the author should have asked a question or obtained access. Also
look for excess scope, speculative generalization, unnecessary abstractions, configuration,
dependencies, fallback paths, defensive branches, or unrelated cleanup. Review added tests for
duplicate coverage, implementation-detail assertions, low-value permutation matrices, and
disproportionate setup or maintenance cost. Prefer the smallest code and test surface that
fully meets the current requirement, while preserving necessary correctness, security,
authorization, and regression coverage.

This is a read-only review: do not edit files. Do not manufacture simplicity findings merely
because another solution is shorter; identify a concrete scope, maintenance, or correctness
cost. If the change is correct and proportionate, say so and name only material residual risks
or test gaps.
```

Repo context worth adding when relevant: pnpm-only; layered architecture
(components → hooks → fn → data-access → db) with `"use server"` + Zod in Server Action files
in `fn/` (non-action helpers such as `with-action.ts` and `*-core.ts` must not carry it) and auth
guards plus org scoping in normal `data-access/` functions (`// org-scope-ok:` seams are
deliberate); never log PII; kebab-case files; 1000-line cap.
