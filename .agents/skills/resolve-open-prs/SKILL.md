---
name: resolve-open-prs
description: Sweep every open PR to merged — survey and queue them, resolve review comments, fix confirmed findings from a multi-model review panel, and merge each one in turn.
argument-hint: "[PR numbers to include — blank = all open PRs]"
disable-model-invocation: true
---

Work the repo's **merge queue** to empty. The main thread is a **conductor**: it surveys, orders, and gates — per-PR legwork (diff comparison, comment fixes, reviews) goes to subagents and the `pr-review-panel` workflow, and only their compact returns enter the main window. Codex mechanics live in the **codex-implementation** and **codex-review** skills (`.claude/skills/codex-*/SKILL.md`) — point subagents there instead of restating commands.

**Guardrails.** `pnpm` only. Never commit to `staging`/`main`. **Never auto-merge a `staging` → `main` promotion PR** — flag it in the report as its own explicit step for the user. If the user explicitly authorizes a promotion, preserve branch ancestry with a merge commit; never squash or rebase the promotion. Draft PRs are flagged, not processed, unless the user named them. Every review finding is verified against the actual code before acting — false positives (including bogus P0s) are common. Never trust exit 0 from a piped command. CodeRabbit is best-effort: carry on without it. Codex is best-effort for fixes only; the panel's Codex review (step 3) is required.

## Phase 1 — Survey & queue

Gather the full picture, then bucket every open PR exactly once:

```bash
gh pr list --state open --json number,title,headRefName,baseRefName,isDraft,mergeable,reviewDecision,statusCheckRollup,createdAt,additions,deletions
gh pr view <n> --json body,comments,reviews,statusCheckRollup   # per PR
# unresolved review threads:
gh api graphql -f query='query{repository(owner:"<o>",name:"<r>"){pullRequest(number:<n>){reviewThreads(first:100){nodes{isResolved path line comments(first:20){nodes{author{login} body}}}}}}}'
```

- **Dedupe first.** PRs that address the same issue or overlap heavily in diff are duplicates: spawn one subagent to compare them and recommend a **winner** (completeness, test coverage, greenness, code quality). Port any clearly superior pieces from the loser into the winner, then close the loser with a comment naming the winner and why. Never process both.
- **Queue order:** (1) dependency order — a PR based on another PR's head branch goes after its base; (2) closest-to-merge first (green CI, fewest unresolved threads); (3) oldest first as tiebreak.

Post the queue — one line per PR with its planned action (merge / close-duplicate / flagged: reason) — before starting Phase 2.

Completion: every open PR is in exactly one bucket — queued, flagged (draft / promotion / blocked), or close-as-duplicate.

## Phase 2 — Per-PR cycle

Run the full cycle for each queued PR in order. `staging` merges go through a GitHub merge queue that squashes and retests each PR on top of the latest `staging`, so a branch that is only behind needs no sync.

1. **Sync** — `gh pr checkout <n>`; confirm `git branch --show-current` is the PR branch before any commit. Read `gh pr view <n> --json mergeStateStatus`; GitHub computes it lazily and often returns `UNKNOWN` right after `staging` moves, so re-query until it settles. Merge `origin/staging` into the branch only when it reports `DIRTY` (a conflict, which also hides CI), or still `UNKNOWN` after a minute; resolve and push. `BEHIND` is fine.
2. **Resolve comments** — one resolver subagent handles every unresolved thread and PR-level comment: verify against the code first; fix valid findings with the **minimal** change (one commit per addressed comment — mechanical fixes may go through the codex-implementation skill, except fixes to sensitive code as implement-ticket step 2 defines it, which a Claude implementer writes); decline false positives and gold-plating with a one-line written reason; reply to each thread and resolve it; push.
3. **Panel** — run the `pr-review-panel` workflow (`.claude/workflows/pr-review-panel.js`) with `args: {pr, base, head}`. It runs a gpt-6.3-astra (codex) reviewer and a fresh Claude reviewer in parallel, then a single adversarial verifier that dedupes and confirms — only **confirmed** findings come back. The result also carries `reviewerFailures`: when it is not empty, a reviewer or the verifier did not finish, so the run is not a review and anything in `unverified` is not confirmed. Fix the cause (for Codex, the upgrade note in the codex-review skill) and rerun the panel. Park the PR if it still fails; never merge on such a run. Fix the confirmed findings (codex-implementation for mechanical work, a Claude implementer for sensitive code), commit, push. If the fixes were substantial, re-run the panel once; **max two rounds** — remaining low-severity nits after round two are judgment calls recorded in the report, not new rounds.
4. **Gate** — `pnpm verify:static` + focused tests green (read real output, not piped exit codes); `gh pr checks <n> --watch` until green; give CodeRabbit up to ~10 min to land if it reviews this PR, then triage its comments like step 2. Never merge on red.
5. **Merge into `staging`** — enqueue the reviewed head; the queue squashes, so `staging` keeps one commit per PR (title `<type>: <imperative, lowercase>` under 70 chars):
   ```bash
   gh pr view <n> --json id -q .id   # read the node id first
   gh api graphql -f query='mutation($id:ID!,$sha:GitObjectID!){enqueuePullRequest(input:{pullRequestId:$id,expectedHeadOid:$sha}){mergeQueueEntry{state position}}}' \
     -f id=<node id> -f sha=<sha>
   ```
   Not `gh pr merge`: on a queued branch it calls `enablePullRequestAutoMerge`, which this repo disallows. The mutation only enqueues, and `expectedHeadOid` refuses a head that moved after review. Poll `gh pr view <n> --json state` until `MERGED` (about 10 min with green checks), then delete the head branch (`git push origin --delete <headRefName>`, only when `gh pr view <n> --json isCrossRepository,headRefName` shows a same-repo head that is not `staging` or `main`) and, if the PR was worked in a worktree, tear it down (`scripts/worktree.sh teardown <name>`); deleting the head of a still-queued PR closes it unmerged. If the PR stays `OPEN` but has left the queue (`gh pr view` lacks the field, so check `isInMergeQueue` via `gh api graphql`), find out why before fixing: `DIRTY` means a conflict, so go back to Sync; otherwise read this PR's group runs (`gh run list --event merge_group --json headBranch,conclusion,databaseId`, filtered to heads starting `gh-readonly-queue/staging/pr-<n>-`). Fix, and enqueue again.

Completion per PR: merged, or parked with a written blocker. A parked PR never silently blocks the queue — record the blocker and move on.

### Promotion exception

A `staging` → `main` promotion is not part of the ordinary queue and always requires explicit user authorization. Recheck its reviews and required CI, then use a merge commit so `main` retains `staging`'s commit ancestry:

```bash
gh pr merge <n> --merge
```

Never squash or rebase a promotion, and never delete the long-lived `staging` branch. If GitHub cannot create the merge commit cleanly, park the promotion and report the blocker instead of choosing another merge method.

## Phase 3 — Report

One compact table: PR · action taken (merged / closed-duplicate / parked / flagged) · comments fixed vs declined · panel rounds and confirmed findings · blockers. Flagged promotion PRs get an explicit "awaiting your call" line.

**Leanness rule.** Subagents return structured summaries under ~200 words (files touched, decisions, verdicts, blockers). The conductor never reads full diffs or issue bodies into its own window — if a subagent starts dumping a diff, tell it to summarize.
