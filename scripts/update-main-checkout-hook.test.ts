import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const HOOK = join(process.cwd(), ".claude/hooks/update-main-checkout.sh");
const EXECUTABLE_MODE = 0o755;
const HANG_SECONDS = 30;
const FETCH_LIMIT_SECONDS = 1;
const MAX_HOOK_MS = 10_000;
let directory: string;
let upstream: string;
let checkout: string;

// The repos see no user or system git config.
const env = () => ({
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.com",
});

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8", env: env() }).trim();
}

function write(root: string, path: string, content: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

function commit(path: string, content: string) {
  write(upstream, path, content);
  git(upstream, "add", "--force", path);
  git(upstream, "commit", "--quiet", "-m", path);
  return git(upstream, "rev-parse", "HEAD");
}

function run(cwd = checkout, extra: Record<string, string> = {}) {
  return spawnSync("/bin/bash", [HOOK], {
    encoding: "utf8", env: { ...env(), CLAUDE_PROJECT_DIR: cwd, ...extra },
  });
}

const head = (cwd = checkout) => git(cwd, "rev-parse", "HEAD");

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "update-main-checkout-"));
  upstream = join(directory, "upstream");
  checkout = join(directory, "check out");
  mkdirSync(upstream);
  git(upstream, "init", "--quiet", "--initial-branch=staging");
  commit(".gitignore", "ignored/\n");
  git(directory, "clone", "--quiet", upstream, checkout);
  git(checkout, "checkout", "--quiet", "--detach");
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

describe("update-main-checkout hook", () => {
  it("moves a detached main checkout, keeps untracked files and says so once", () => {
    const old = head();
    const latest = commit("new.txt", "new");
    write(checkout, "notes/mine.md", "mine");
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(
      `Main checkout moved to origin/staging: ${old.slice(0, 7)} -> ${latest.slice(0, 7)} (1 commits).\n`
    );
    expect(head()).toBe(latest);
    expect(readFileSync(join(checkout, "notes/mine.md"), "utf8")).toBe("mine");
  });

  it("mentions changed dependencies", () => {
    commit("package.json", "{}");
    expect(run().stdout).toContain("run pnpm install");
  });

  it("is silent when already current", () => {
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
  });

  it("leaves a checkout on a branch alone", () => {
    git(checkout, "checkout", "--quiet", "-b", "feat/work");
    const old = head();
    commit("new.txt", "new");
    expect(run().stdout).toBe("");
    expect(head()).toBe(old);
  });

  it("leaves a detached linked worktree alone", () => {
    const linked = join(directory, "linked");
    git(checkout, "worktree", "add", "--quiet", "--detach", linked);
    const old = head(linked);
    commit("new.txt", "new");
    expect(run(linked).stdout).toBe("");
    expect(head(linked)).toBe(old);
  });

  it("stays on tracked changes", () => {
    const old = head();
    commit("new.txt", "new");
    write(checkout, ".gitignore", "edited\n");
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("uncommitted changes");
    expect(head()).toBe(old);
  });

  it.each([["and staging moved", true], ["and staging did not move", false]])("stays when HEAD has a commit of its own %s", (_label, moved) => {
    write(checkout, "local.txt", "local");
    git(checkout, "add", "local.txt");
    git(checkout, "commit", "--quiet", "-m", "local");
    const old = head();
    if (moved) commit("new.txt", "new");
    expect(run().stdout).toContain("commits that are not on it");
    expect(head()).toBe(old);
  });

  it.each([
    ["an untracked file", "new.txt", "new.txt"],
    ["an ignored file", "ignored/keep.txt", "ignored/keep.txt"],
    ["a file where a folder is needed", "docs", "docs/a.md"],
    ["a folder where a file is needed", "docs/mine.md", "docs"],
  ])("never overwrites %s", (_label, mine, theirs) => {
    const old = head();
    commit(theirs, "theirs");
    write(checkout, mine, "mine");
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("in the way");
    expect(head()).toBe(old);
    expect(readFileSync(join(checkout, mine), "utf8")).toBe("mine");
  });

  it("is a silent no-op when the remote is unreachable", () => {
    const old = head();
    git(checkout, "remote", "set-url", "origin", join(directory, "missing"));
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
    expect(head()).toBe(old);
  });

  it("gives up silently on a hanging fetch", () => {
    const ssh = join(directory, "slow-ssh");
    const marker = join(directory, "ssh-ran");
    writeFileSync(ssh, `#!/bin/sh\ntouch '${marker}'\nsleep ${HANG_SECONDS}\n`, { mode: EXECUTABLE_MODE });
    git(checkout, "remote", "set-url", "origin", "ssh://unreachable.invalid/repo");
    const started = Date.now();
    const result = run(checkout, {
      GIT_SSH_COMMAND: `'${ssh}'`,
      SESSION_UPDATE_FETCH_SECONDS: String(FETCH_LIMIT_SECONDS),
    });
    expect(Date.now() - started).toBeLessThan(MAX_HOOK_MS);
    expect(existsSync(marker)).toBe(true);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
  });
});
