import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const WORKTREE_DIR = ".worktrees";
export const LEGACY_WORKTREE_DIRS = [".claude/worktrees"] as const;
const REPO = "clients";

export type RunOptions = {
  cwd?: string;
  log?: (line: string) => void;
  backgroundRm?: boolean;
};

export type PrunedItem = { path: string; branch: string; head: string };
export type SkippedItem = {
  path: string;
  branch: string;
  reason: "locked" | "dirty" | "unmerged" | "current";
};
export type PruneResult = {
  base: string;
  dryRun: boolean;
  pruned: PrunedItem[];
  skipped: SkippedItem[];
};

type Remote = { name: string; url: string };

function findUpstream(cwd: string, repo: string): { remote: string; fork: boolean } | null {
  const r = spawnSync("git", ["config", "--get-regexp", "^remote\\..+\\.url$"], {
    cwd,
    encoding: "utf8",
  });
  if (r.status !== 0) return null;
  const seen = new Map<string, Remote>();
  for (const line of r.stdout.split("\n")) {
    const m = /^remote\.(.+)\.url (.+)$/.exec(line.trim());
    if (m?.[1] && m[2] && !seen.has(m[1])) seen.set(m[1], { name: m[1], url: m[2] });
  }
  const escaped = repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(
    `^(?:https://(?:[^@/]+@)?github\\.com/|git@github\\.com:|ssh://git@github\\.com/)capybara-hq/${escaped}(?:\\.git)?/?$`,
    "i",
  );
  const matches = [...seen.values()].filter((x) => re.test(x.url));
  const hit = matches.find((x) => x.name === "origin") ?? matches[0];
  return hit === undefined ? null : { remote: hit.name, fork: hit.name !== "origin" };
}

function git(args: string[], cwd: string, maxBuffer = 16 * 1024 * 1024): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

export function mainRoot(cwd: string): string {
  const first = git(["worktree", "list", "--porcelain"], cwd).split("\n")[0] ?? "";
  const root = first.replace(/^worktree /, "");
  if (!root) throw new Error("Could not locate main worktree (`git worktree list` returned empty)");
  return root;
}

export function dirNameForBranch(branch: string): string {
  return branch.replace(/[^A-Za-z0-9._-]/g, "-");
}

function ensureIgnored(root: string): void {
  const r = spawnSync("git", ["check-ignore", "-q", `${WORKTREE_DIR}/probe`], { cwd: root });
  if (r.status !== 0) {
    throw new Error(
      `${WORKTREE_DIR}/ is not ignored by .gitignore; add it before creating worktrees inside the checkout`,
    );
  }
}

const NEW_USAGE = [
  "Usage: pnpm wt:new <branch> [--from <ref>] [--no-install]",
  "       The branch name must be the first argument; options come after it.",
].join("\n");

function remoteNames(root: string): string[] {
  try {
    const out = git(["remote"], root)
      .split("\n")
      .map((x) => x.trim())
      .filter(Boolean);
    return out.length > 0 ? out : ["origin"];
  } catch {
    return ["origin"];
  }
}

export function parseNewArgs(
  argv: string[],
  remotes: string[],
  defaultFrom: string,
): { branch: string; from: string; install: boolean } {
  const first = argv[0];
  if (first === undefined) throw new Error(`Missing branch name.\n${NEW_USAGE}`);
  if (first.startsWith("-")) {
    throw new Error(
      `The first argument must be the branch name, got option \`${first}\`.\n${NEW_USAGE}`,
    );
  }

  const positionals: string[] = [];
  let from = defaultFrom;
  let install = true;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--from") {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("-")) {
        throw new Error(`Missing value after --from.\n${NEW_USAGE}`);
      }
      from = v;
      i++;
      continue;
    }
    if (a.startsWith("--from=")) {
      const v = a.slice("--from=".length);
      if (!v) throw new Error(`Missing value after --from=.\n${NEW_USAGE}`);
      from = v;
      continue;
    }
    if (a === "--no-install") {
      install = false;
      continue;
    }
    if (a.startsWith("-")) throw new Error(`Unknown option \`${a}\`.\n${NEW_USAGE}`);
    positionals.push(a);
  }

  if (positionals.length > 1) {
    throw new Error(`Expected one branch name, got ${positionals.length}.\n${NEW_USAGE}`);
  }
  const branch = positionals[0] as string;
  const hitRemote = remotes.find((r) => branch === r || branch.startsWith(`${r}/`));
  if (hitRemote) {
    throw new Error(
      `Branch name \`${branch}\` starts with remote name \`${hitRemote}\`.\n${NEW_USAGE}`,
    );
  }
  return { branch, from, install };
}

export function parseRmArgs(argv: string[]): { name: string; force: boolean } {
  const usage = "Usage: pnpm wt:rm <branch|dir> [--force]";
  const positionals: string[] = [];
  let force = false;
  for (const a of argv) {
    if (a === "--force") force = true;
    else if (a.startsWith("-")) throw new Error(`Unknown option \`${a}\`.\n${usage}`);
    else positionals.push(a);
  }
  if (positionals.length !== 1) throw new Error(usage);
  return { name: positionals[0] as string, force };
}

export function parsePruneArgs(argv: string[]): { dryRun: boolean; fetch: boolean } {
  const usage = "Usage: pnpm wt:prune [--dry-run] [--no-fetch]";
  let dryRun = false;
  let fetch = true;
  for (const a of argv) {
    if (a === "--dry-run") dryRun = true;
    else if (a === "--no-fetch") fetch = false;
    else if (a.startsWith("-")) throw new Error(`Unknown option \`${a}\`.\n${usage}`);
    else throw new Error(`Unexpected argument \`${a}\`.\n${usage}`);
  }
  return { dryRun, fetch };
}

type WorktreeEntry = { path: string; head: string; branch: string | null; locked: boolean };

function listWorktrees(root: string): WorktreeEntry[] {
  const raw = git(["worktree", "list", "--porcelain"], root);
  if (!raw) return [];
  return raw
    .split("\n\n")
    .filter(Boolean)
    .map((block) => {
      let path = "";
      let head = "";
      let branch: string | null = null;
      let locked = false;
      for (const line of block.split("\n")) {
        if (line.startsWith("worktree ")) path = line.slice("worktree ".length);
        else if (line.startsWith("HEAD ")) head = line.slice("HEAD ".length);
        else if (line.startsWith("branch ")) branch = line.slice("branch ".length);
        else if (line === "locked" || line.startsWith("locked ")) locked = true;
      }
      return { path, head, branch, locked };
    });
}

function managedDirs(root: string): string[] {
  return [WORKTREE_DIR, ...LEGACY_WORKTREE_DIRS].map((d) => resolve(root, d));
}

function isManagedPath(wtPath: string, dirs: string[]): boolean {
  return dirs.some((dir) => wtPath.startsWith(`${dir}/`));
}

function refExists(root: string, ref: string): boolean {
  return spawnSync("git", ["show-ref", "--verify", "--quiet", ref], { cwd: root }).status === 0;
}

export function cmdNew(argv: string[], opts: RunOptions = {}): string {
  const log = opts.log ?? console.log;
  const root = mainRoot(opts.cwd ?? process.cwd());
  const upstream = findUpstream(root, REPO);
  const upstreamRemote = upstream?.remote ?? "origin";
  const { branch, from, install } = parseNewArgs(argv, remoteNames(root), `${upstreamRemote}/main`);
  if (spawnSync("git", ["check-ref-format", "--branch", branch], { cwd: root }).status !== 0) {
    throw new Error(`\`${branch}\` is not a valid git branch name`);
  }
  ensureIgnored(root);
  const dirName = dirNameForBranch(branch);
  for (const baseDir of managedDirs(root)) {
    const existing = resolve(baseDir, dirName);
    if (existsSync(existing)) {
      throw new Error(`Worktree directory already exists: ${existing} (run pnpm wt:rm first)`);
    }
  }
  const target = resolve(root, WORKTREE_DIR, dirName);

  for (const remote of new Set([upstreamRemote, "origin"])) {
    execFileSync("git", ["fetch", remote], { cwd: root, stdio: "inherit" });
  }
  let mode: string;
  if (refExists(root, `refs/heads/${branch}`)) {
    execFileSync("git", ["worktree", "add", target, branch], { cwd: root, stdio: "inherit" });
    mode = "checked out existing local branch";
  } else if (refExists(root, `refs/remotes/origin/${branch}`)) {
    execFileSync("git", ["worktree", "add", "--track", "-b", branch, target, `origin/${branch}`], {
      cwd: root,
      stdio: "inherit",
    });
    mode = "checked out remote branch";
  } else {
    execFileSync("git", ["worktree", "add", "--no-track", "-b", branch, target, from], {
      cwd: root,
      stdio: "inherit",
    });
    mode = `Created from ${from}, not pushed yet; push with git push -u origin ${branch}`;
  }

  if (install) {
    execFileSync("pnpm", ["install", "--prefer-offline"], { cwd: target, stdio: "inherit" });
  }
  log(
    JSON.stringify(
      { path: target, branch, mode, installed: install, next: `cd ${target}` },
      null,
      2,
    ),
  );
  return target;
}

export function cmdRm(argv: string[], opts: RunOptions = {}): string {
  const log = opts.log ?? console.log;
  const { name, force } = parseRmArgs(argv);
  const root = mainRoot(opts.cwd ?? process.cwd());
  const dirs = managedDirs(root);
  const slug = dirNameForBranch(name);
  let candidate: string | null = null;
  for (const dir of dirs) {
    const byExact = resolve(dir, name);
    if (isManagedPath(byExact, dirs) && existsSync(byExact)) {
      candidate = byExact;
      break;
    }
    const bySlug = resolve(dir, slug);
    if (isManagedPath(bySlug, dirs) && existsSync(bySlug)) {
      candidate = bySlug;
      break;
    }
  }
  if (!candidate) {
    for (const entry of listWorktrees(root).slice(1)) {
      if (
        isManagedPath(entry.path, dirs) &&
        entry.branch === `refs/heads/${name}` &&
        existsSync(entry.path)
      ) {
        candidate = entry.path;
        break;
      }
    }
  }
  if (!candidate) throw new Error(`Worktree not found under ${WORKTREE_DIR}/: ${name}`);
  const args = ["worktree", "remove", candidate];
  if (force) args.push("--force");
  execFileSync("git", args, { cwd: root, stdio: "inherit" });
  execFileSync("git", ["worktree", "prune"], { cwd: root, stdio: "inherit" });
  log(`Removed ${candidate}`);
  return candidate;
}

function safeRealpath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function isEntryMerged(
  root: string,
  baseRef: string,
  mainTree: string,
  mainCommits: Set<string>,
  head: string,
): boolean {
  if (mainCommits.has(head)) return true;
  const mt = spawnSync("git", ["merge-tree", "--write-tree", baseRef, head], {
    cwd: root,
    encoding: "utf8",
  });
  return mt.status === 0 && (mt.stdout ?? "").trim() === mainTree;
}

function classifyPruneEntry(
  entry: WorktreeEntry,
  ctx: {
    root: string;
    baseRef: string;
    mainTree: string;
    mainCommits: Set<string>;
    callerCwd: string;
  },
): { kind: "prune"; item: PrunedItem } | { kind: "skip"; item: SkippedItem } {
  const branch = entry.branch ? entry.branch.replace(/^refs\/heads\//, "") : "(detached)";
  const entryReal = safeRealpath(entry.path);
  const isCurrent =
    ctx.callerCwd === entry.path ||
    ctx.callerCwd.startsWith(`${entry.path}/`) ||
    ctx.callerCwd === entryReal ||
    ctx.callerCwd.startsWith(`${entryReal}/`);
  if (isCurrent) return { kind: "skip", item: { path: entry.path, branch, reason: "current" } };
  if (entry.locked) return { kind: "skip", item: { path: entry.path, branch, reason: "locked" } };

  const status = spawnSync("git", ["--no-optional-locks", "status", "--porcelain"], {
    cwd: entry.path,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (status.status !== 0 || (status.stdout ?? "").trim() !== "") {
    return { kind: "skip", item: { path: entry.path, branch, reason: "dirty" } };
  }
  if (!isEntryMerged(ctx.root, ctx.baseRef, ctx.mainTree, ctx.mainCommits, entry.head)) {
    return { kind: "skip", item: { path: entry.path, branch, reason: "unmerged" } };
  }
  return { kind: "prune", item: { path: entry.path, branch, head: entry.head.slice(0, 9) } };
}

function removePrunedWorktrees(root: string, pruned: PrunedItem[], backgroundRm: boolean): void {
  let trashDir: string | null = null;
  pruned.forEach((item, idx) => {
    if (backgroundRm && existsSync(join(item.path, "node_modules"))) {
      if (!trashDir) {
        trashDir = resolve(root, WORKTREE_DIR, `.trash-${process.pid}-${Date.now()}`);
        mkdirSync(trashDir, { recursive: true });
      }
      renameSync(item.path, join(trashDir, `${idx}-${basename(item.path)}`));
    } else {
      rmSync(item.path, { recursive: true, force: true });
    }
  });
  execFileSync("git", ["worktree", "prune"], { cwd: root, stdio: "inherit" });
  if (!trashDir) return;
  const rmBin = existsSync("/bin/rm") ? "/bin/rm" : null;
  const child = rmBin
    ? spawn(rmBin, ["-rf", trashDir], { detached: true, stdio: "ignore" })
    : spawn(
        process.execPath,
        ["-e", "require('node:fs').rmSync(process.argv[1],{recursive:true,force:true})", trashDir],
        { detached: true, stdio: "ignore" },
      );
  child.unref();
}

export function cmdPrune(argv: string[], opts: RunOptions = {}): PruneResult {
  const log = opts.log ?? console.log;
  const { dryRun, fetch } = parsePruneArgs(argv);
  const root = mainRoot(opts.cwd ?? process.cwd());
  const upstream = findUpstream(root, REPO);
  const upstreamRemote = upstream?.remote ?? "origin";
  const baseRef = `${upstreamRemote}/main`;

  if (fetch) {
    execFileSync("git", ["fetch", upstreamRemote, "main"], { cwd: root, stdio: "inherit" });
  }

  const mainTree = git(["rev-parse", `${baseRef}^{tree}`], root);
  const mainCommits = new Set(
    git(["rev-list", baseRef], root, 64 * 1024 * 1024)
      .split("\n")
      .filter(Boolean),
  );

  const dirs = managedDirs(root);
  const callerCwd = safeRealpath(resolve(opts.cwd ?? process.cwd()));
  const pruned: PrunedItem[] = [];
  const skipped: SkippedItem[] = [];

  for (const entry of listWorktrees(root).slice(1)) {
    if (!isManagedPath(entry.path, dirs) || !existsSync(entry.path)) continue;
    const verdict = classifyPruneEntry(entry, { root, baseRef, mainTree, mainCommits, callerCwd });
    if (verdict.kind === "prune") pruned.push(verdict.item);
    else skipped.push(verdict.item);
  }

  if (!dryRun) {
    removePrunedWorktrees(root, pruned, opts.backgroundRm !== false);
  }

  const result: PruneResult = { base: baseRef, dryRun, pruned, skipped };
  log(JSON.stringify(result, null, 2));
  return result;
}

export function cmdLs(opts: RunOptions = {}): void {
  execFileSync("git", ["worktree", "list"], {
    cwd: mainRoot(opts.cwd ?? process.cwd()),
    stdio: "inherit",
  });
}

export function main(argv: string[]): number {
  const [sub, ...rest] = argv;
  try {
    if (sub === "new") cmdNew(rest);
    else if (sub === "rm") cmdRm(rest);
    else if (sub === "prune") cmdPrune(rest);
    else if (sub === "ls" || sub === undefined) cmdLs();
    else throw new Error(`Unknown subcommand \`${sub}\`; expected: new / rm / prune / ls`);
    return 0;
  } catch (err) {
    console.error(`[worktree] ${(err as Error).message}`);
    return 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
