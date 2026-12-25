#!/usr/bin/env bash
# SessionStart hook: keep a detached main checkout at origin/staging, so a new session does not
# start from a weeks-old tree. It moves only when nothing can be lost: main checkout (never a
# linked worktree), detached HEAD (never a branch), HEAD already part of origin/staging, no
# tracked changes, no merge/rebase/bisect in progress, and no untracked or ignored file where
# the new commit adds one. Offline or slow is a silent no-op. Always exits 0.
# Prints one line when it moved, or why a stale detached checkout stayed where it is.

REMOTE="origin"
BRANCH="staging"
TARGET="refs/remotes/$REMOTE/$BRANCH"
FETCH_LIMIT_SECONDS="${SESSION_UPDATE_FETCH_SECONDS:-8}"
TICKS_PER_SECOND=10

say() { echo "Main checkout $*"; }
stay() { say "not updated to $REMOTE/$BRANCH (${behind} commits behind): $*"; exit 0; }

cd "${CLAUDE_PROJECT_DIR:-$PWD}" 2>/dev/null || exit 0
top="$(git rev-parse --show-toplevel 2>/dev/null)" || exit 0
cd "$top" || exit 0
# A linked worktree has its own git dir; only the main checkout's is the common one.
[ "$(git rev-parse --absolute-git-dir)" = "$(cd "$(git rev-parse --git-common-dir)" && pwd -P)" ] || exit 0
git symbolic-ref --quiet HEAD >/dev/null && exit 0

# `timeout` is not on macOS. Job control puts the fetch in its own process group, so the
# watchdog also stops the ssh or https helper it started.
set -m
GIT_TERMINAL_PROMPT=0 git fetch --quiet --no-write-fetch-head --no-tags --no-recurse-submodules "$REMOTE" \
  "+refs/heads/$BRANCH:$TARGET" </dev/null >/dev/null 2>&1 &
fetch=$!
set +m
ticks=$((FETCH_LIMIT_SECONDS * TICKS_PER_SECOND))
while kill -0 "$fetch" 2>/dev/null; do
  if [ "$ticks" -le 0 ]; then
    kill -TERM -- "-$fetch" 2>/dev/null
    sleep 0.2
    kill -KILL -- "-$fetch" 2>/dev/null
    wait "$fetch" 2>/dev/null
    exit 0
  fi
  sleep 0.1
  ticks=$((ticks - 1))
done
wait "$fetch" 2>/dev/null || exit 0

old="$(git rev-parse --verify --quiet HEAD)" || exit 0
new="$(git rev-parse --verify --quiet "$TARGET")" || exit 0
[ "$old" != "$new" ] || exit 0
behind="$(git rev-list --count "$old..$new")"
git merge-base --is-ancestor "$old" "$new" || stay "HEAD has commits that are not on it"
for state in rebase-merge rebase-apply MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD BISECT_LOG; do
  [ ! -e "$(git rev-parse --git-path "$state")" ] || stay "a merge, rebase or bisect is in progress"
done
[ -z "$(git status --porcelain --untracked-files=no)" ] || stay "it has uncommitted changes to tracked files"

# Someone may have switched to a branch while the fetch ran.
git symbolic-ref --quiet HEAD >/dev/null && exit 0
# Without --no-overwrite-ignore, git replaces ignored files without asking.
git checkout --quiet --no-overwrite-ignore --detach "$new" >/dev/null 2>&1 ||
  stay "git refused the checkout, probably because an untracked file is in the way"

note=""
git diff --quiet "$old" "$new" -- package.json pnpm-lock.yaml pnpm-workspace.yaml ||
  note=" Dependencies changed: run pnpm install before running the app."
say "moved to $REMOTE/$BRANCH: $(git rev-parse --short "$old") -> $(git rev-parse --short "$new") (${behind} commits).${note}"
exit 0
