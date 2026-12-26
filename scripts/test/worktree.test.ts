import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cmdNew, cmdPrune, cmdRm, WORKTREE_DIR } from "../worktree.ts";

const GITHOOKS_DIR = fileURLToPath(new URL("../../.githooks", import.meta.url));

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
}

function runGit(cwd: string, ...args: string[]) {
  return spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8" },
  );
}

type Sandbox = { base: string; main: string; origin: string; cleanup: () => void };

function makeRepo(): Sandbox {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "cap-clients-wt-")));
  const origin = join(base, "origin.git");
  const seed = join(base, "seed");
  const main = join(base, "main");
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  mkdirSync(seed);
  git(seed, "init", "-q", "-b", "main");
  writeFileSync(join(seed, ".gitignore"), "node_modules\n.worktrees/\n.claude/worktrees/\n");
  git(seed, "add", ".");
  git(seed, "commit", "-q", "-m", "init");
  git(seed, "remote", "add", "origin", origin);
  git(seed, "push", "-q", "origin", "main");
  git(base, "clone", "-q", origin, main);
  return { base, main, origin, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

describe("clients worktree tool", () => {
  let sb: Sandbox;
  const log = () => {};

  beforeAll(() => {
    sb = makeRepo();
  });
  afterAll(() => sb.cleanup());

  it("creates, prunes, and removes worktrees across .worktrees and legacy .claude/worktrees", () => {
    const mergedWt = cmdNew(["feat/merged", "--no-install"], { cwd: sb.main, log });
    expect(mergedWt).toBe(join(sb.main, WORKTREE_DIR, "feat-merged"));

    const dirtyWt = join(sb.main, WORKTREE_DIR, "feat-dirty");
    git(sb.main, "worktree", "add", "-q", "--no-track", "-b", "feat/dirty", dirtyWt, "origin/main");
    writeFileSync(join(dirtyWt, "wip.txt"), "wip\n");

    const legacyWt = join(sb.main, ".claude/worktrees/feat-legacy");
    mkdirSync(join(sb.main, ".claude/worktrees"), { recursive: true });
    git(sb.main, "worktree", "add", "-q", "--no-track", "-b", "feat/legacy", legacyWt);

    const fromInside = cmdPrune(["--dry-run", "--no-fetch"], {
      cwd: mergedWt,
      log,
      backgroundRm: false,
    });
    expect(fromInside.skipped).toContainEqual({
      path: mergedWt,
      branch: "feat/merged",
      reason: "current",
    });

    const res = cmdPrune(["--no-fetch"], { cwd: sb.main, log, backgroundRm: false });
    expect(res.pruned.map((p) => p.branch).sort()).toEqual(["feat/legacy", "feat/merged"]);
    expect(res.skipped).toEqual([{ path: dirtyWt, branch: "feat/dirty", reason: "dirty" }]);
    expect(existsSync(mergedWt)).toBe(false);
    expect(existsSync(legacyWt)).toBe(false);
    expect(existsSync(dirtyWt)).toBe(true);

    expect(() => cmdRm([".."], { cwd: sb.main, log })).toThrow(/not found/);
    expect(cmdRm(["feat/dirty", "--force"], { cwd: sb.main, log })).toBe(dirtyWt);
    expect(existsSync(dirtyWt)).toBe(false);
  });
});

describe("clients universal .githooks", () => {
  let sb: Sandbox;
  let wt: string;

  beforeAll(() => {
    sb = makeRepo();
    cpSync(GITHOOKS_DIR, join(sb.main, ".githooks"), { recursive: true });
    const ciInstall = spawnSync(process.execPath, [join(sb.main, ".githooks/install.mjs")], {
      cwd: sb.main,
      encoding: "utf8",
      env: { ...process.env, CI: "true" },
    });
    expect(ciInstall.status, ciInstall.stderr).toBe(0);
    expect(() => git(sb.main, "config", "--local", "--get", "core.hooksPath")).toThrow();

    const install = spawnSync(process.execPath, [join(sb.main, ".githooks/install.mjs")], {
      cwd: sb.main,
      encoding: "utf8",
      env: { ...process.env, CI: "" },
    });
    expect(install.status, install.stderr).toBe(0);
    wt = join(sb.main, ".worktrees/feat-ok");
    git(sb.main, "worktree", "add", "-q", "--no-track", "-b", "feat/ok", wt, "origin/main");
    cpSync(GITHOOKS_DIR, join(wt, ".githooks"), { recursive: true });
  });
  afterAll(() => sb.cleanup());

  it("blocks direct commits and task-branch switches in main checkout", () => {
    expect(git(sb.main, "config", "--local", "--get", "core.hooksPath")).toBe(".githooks");
    writeFileSync(join(sb.main, "bad.txt"), "bad\n");
    git(sb.main, "add", "bad.txt");
    expect(runGit(sb.main, "commit", "-m", "chore: direct on main").status).not.toBe(0);
    git(sb.main, "reset", "--hard", "-q");

    expect(runGit(sb.main, "switch", "-c", "feat/nope").status).not.toBe(0);
    expect(git(sb.main, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
  });

  it("allows worktree commits and task pushes while blocking pushes to main", () => {
    writeFileSync(join(wt, "ok.txt"), "ok\n");
    git(wt, "add", "ok.txt");
    expect(runGit(wt, "commit", "-m", "feat: ok").status).toBe(0);
    expect(runGit(wt, "push", "-u", "origin", "feat/ok").status).toBe(0);
    expect(runGit(wt, "push", "origin", "HEAD:main").status).not.toBe(0);
  });
});
