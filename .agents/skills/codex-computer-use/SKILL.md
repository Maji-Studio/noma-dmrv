---
name: codex-computer-use
description: Ask Codex CLI (gpt-6.3-astra, high reasoning) to run local app verification that needs computer use (browser automation, screenshots, app launching, independent runtime inspection). Use in interactive sessions, or when the permission mode allows `-s danger-full-access`. In auto mode verify with a Playwright spec instead. Fall back to the claude-in-chrome MCP tools if codex fails or the task needs the user's own logged-in browser session.
---

Delegate **local app verification** (browser automation, screenshots, app launch, runtime
inspection) to the Codex CLI (gpt-6.3-astra, high reasoning) with computer use. This is the
way to verify UI behavior when computer use is available and allowed; **claude-in-chrome is the
fallback**. In auto mode the Playwright path is the default (see Shared invocation rules). Codex output is
**evidence, not authority** — read the report and screenshots and judge them yourself.

Do **not** use this for ordinary code reading, typechecking, linting, or tests Claude can run
directly. Launching apps/browsers to verify requested work is fine without asking; ask first
only if the run could disrupt the user's environment (closing apps, changing system settings,
or acting on real accounts/data).

## Safety preamble

Every Codex prompt this skill writes opens with the text of `codex-safety-preamble.md`, the file beside this skill's folder (in noma-dmrv: `.agents/skills/codex-safety-preamble.md`); the review target or task follows it. Write the task part to `$ARTIFACT_DIR/task.md` with the Write tool, then join the two into `$PROMPT`:

```bash
PREAMBLE="<this skill's folder>/../codex-safety-preamble.md"
[ -s "$PREAMBLE" ] || { echo "missing Codex safety preamble: $PREAMBLE" >&2; exit 1; }
cat "$PREAMBLE" "$ARTIFACT_DIR/task.md" > "$PROMPT" || exit 1
```

When a command below runs in the background (`codex exec` or a stdin-fed `codex review`), pass the prompt file as stdin (`- < prompt.md`); without it the process waits on "Reading additional input from stdin" and hangs.

## Shared invocation rules

- **Auto mode uses Playwright.** In auto/unattended mode the permission classifier often denies
  `-s danger-full-access` and every credential-materialization workaround (verified
  2026-07-09, mixed on 2026-10-17). Verify with a throwaway Playwright spec on the project's
  authenticated-page fixture (see the project's testing docs and its UI verification notes) and
  read the PNGs. Interactive sessions may use the codex path; in auto mode go straight to Playwright. Read-only codex runs (`-s read-only`) are unaffected.
- Locate the binary with the PATH-then-bundle fallback and always call it via `"$CODEX"`:
  ```bash
  CODEX="$(command -v codex || echo "$HOME/Library/pnpm/bin/codex")"
  ```
- Codex runs can exceed the Bash tool's 10-minute timeout. Either pass an explicit longer
  `timeout` to the Bash tool, or start the command with `run_in_background` and read `$REPORT`
  when its exit notification arrives. The notification is the signal; leave the run alone until then.
- If `codex` is not installed or the command fails, report the error, then fall back to the
  **claude-in-chrome MCP** tools (or offer to verify directly).

## Workflow

1. **Set up the artifact directory:**
   ```bash
   ARTIFACT_DIR="$(mktemp -d "${TMPDIR:-/tmp}/codex-computer-use.XXXXXX")"
   REPORT="$ARTIFACT_DIR/report.md"
   PROMPT="$ARTIFACT_DIR/prompt.md"
   ```
2. **Write the self-contained task part** to `$ARTIFACT_DIR/task.md`: repo path, the exact flow to drive,
   constraints, the artifact dir for screenshots, and the report format (see below).
   Explicitly tell the launched process: **You are the Codex computer-use worker launched by
   this workflow. Operate the available browser/computer surface directly. Do not invoke the
   repository's `codex-computer-use` skill, run `codex exec`, or launch any other Codex
   process; those actions recursively re-enter this workflow.**
   Then run the join under Safety preamble to create `$PROMPT`.
3. **Run non-interactively:**
   ```bash
   "$CODEX" exec \
     -m gpt-6.3-astra -c 'model_reasoning_effort="high"' \
     -C "$PWD" \
     --add-dir "$ARTIFACT_DIR" \
     -s danger-full-access \
     -o "$REPORT" \
     "$(cat "$PROMPT")"
   ```
   Use `-s danger-full-access` for GUI automation / screenshots / outside-repo access. Prefer
   `-s workspace-write` for non-GUI checks. Add `--skip-git-repo-check` when running outside a
   git repo.
4. **Read the report**, open/reference the screenshot paths, and summarize for the user with a
   pass/fail per acceptance check.

## Repo specifics to inject into the prompt

- **Dev server:** `http://localhost:3100`. Assume it's already running; if it isn't, note
  that in the report rather than starting a second instance.
- **Sign-in:** read `ADMIN_EMAIL` and `ADMIN_PASSWORD` from `.env.local` in the repo root and
  use them on the login form (this is the same source the E2E fixtures use). **Never hardcode
  credentials, and never print these values in the report.**
- **Screenshots** go into `$ARTIFACT_DIR`; the report lists each screenshot path and what it
  shows.

## Report format the prompt should request

- Steps performed.
- What was observed vs. expected.
- Pass/fail per acceptance check.
- Anything blocked or uncertain.

## Example prompt skeleton

Write this task part to `$ARTIFACT_DIR/task.md`, then run the join under Safety preamble to create `$PROMPT`.

```text
Repository: /Users/kenji/Dropbox/Maji/18 Dark Earth Carbon/noma-dmrv
Artifact directory: <ARTIFACT_DIR> (save screenshots here; write your report to report.md here)

You are the Codex computer-use worker launched by this workflow. Operate the available
browser/computer surface directly. Do not invoke the repository's codex-computer-use skill,
run codex exec, or launch any other Codex process; those actions recursively re-enter this
workflow.

The dev server should be running at http://localhost:3100 — if it is not, note that and stop.
Sign in by reading ADMIN_EMAIL and ADMIN_PASSWORD from .env.local in the repo root. Never
print those values anywhere in the report.

Flow to verify:
- <navigate to ...>
- <perform action ...>
- <capture a screenshot after each key step into the artifact dir>

Acceptance checks:
- <expected observable outcome 1>
- <expected observable outcome 2>

Report: steps performed, observed vs expected, pass/fail per acceptance check, each
screenshot path with a one-line caption, and anything blocked or uncertain.
```
