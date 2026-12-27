/**
 * Checks a contributor's environment (`pnpm doctor:env`; plain `pnpm doctor` is pnpm's own command).
 *
 *   node scripts/doctor.ts [--json] [--fix]
 *
 * Runs before `pnpm install`, so it imports only Node built-ins.
 * `--fix` runs `pnpm install` when `deps` fails and installs `.githooks` when `git-hooks` fails.
 */
import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export type CheckStatus = "pass" | "fail" | "warn" | "skip";

export type Check = {
  id: string;
  title: string;
  status: CheckStatus;
  detail: string;
  fix?: string;
};

export type DoctorEnv = {
  root: string;
  exec(cmd: string, args: string[]): { status: number; stdout: string };
  readFile(relPath: string): string | null;
  isSymlinkTo(relPath: string, target: string): boolean;
  nodeVersion: string;
};

const REPO = "clients";
const REMOTE_RE = new RegExp(
  `^(?:https://(?:[^@/]+@)?github\\.com/|git@github\\.com:|ssh://git@github\\.com/)capybara-hq/${REPO}(?:\\.git)?/?$`,
  "i",
);

function major(version: string): number {
  return Number.parseInt(version.trim().replace(/^v/, ""), 10);
}

/** Parses `git config --get-regexp ^remote\..+\.url$` and returns the upstream remote (preferring `origin`). */
export function findUpstream(raw: string): { remote: string; fork: boolean } | null {
  const remotes: { name: string; url: string }[] = [];
  for (const line of raw.split("\n")) {
    const match = /^remote\.(.+)\.url\s+(.+)$/.exec(line.trim());
    if (match?.[1] && match[2]) remotes.push({ name: match[1], url: match[2].trim() });
  }
  const matches = remotes.filter((r) => REMOTE_RE.test(r.url));
  const hit = matches.find((r) => r.name === "origin") ?? matches[0];
  if (!hit) return null;
  return { remote: hit.name, fork: hit.name !== "origin" };
}

function checkNode(env: DoctorEnv): Check {
  const ok = major(env.nodeVersion) >= 24;
  return {
    id: "node",
    title: "Node.js >= 24",
    status: ok ? "pass" : "fail",
    detail: `found ${env.nodeVersion}`,
    ...(ok ? {} : { fix: "Install Node.js 24 (for example with nvm, fnm or mise)." }),
  };
}

function checkPnpm(env: DoctorEnv): Check {
  const pnpm = env.exec("pnpm", ["--version"]);
  const ok = pnpm.status === 0 && major(pnpm.stdout) === 10;
  return {
    id: "pnpm",
    title: "pnpm 10",
    status: ok ? "pass" : "fail",
    detail: pnpm.status === 0 ? `found ${pnpm.stdout.trim()}` : "pnpm not found",
    ...(ok
      ? {}
      : { fix: "Install pnpm 10: corepack enable && corepack prepare pnpm@10 --activate" }),
  };
}

function checkDeps(env: DoctorEnv): Check {
  const installed = env.readFile("node_modules/.pnpm/lock.yaml");
  const lock = env.readFile("pnpm-lock.yaml");
  const ok = installed !== null && lock !== null && installed === lock;
  let detail: string;
  if (ok) detail = "node_modules matches pnpm-lock.yaml";
  else if (installed === null) detail = "dependencies are not installed";
  else detail = "node_modules differs from pnpm-lock.yaml";
  return {
    id: "deps",
    title: "Dependencies match the lockfile",
    status: ok ? "pass" : "fail",
    detail,
    ...(ok ? {} : { fix: "pnpm install" }),
  };
}

function checkSkillsLink(env: DoctorEnv): Check {
  const ok = env.isSymlinkTo(".claude/skills", "../.agents/skills");
  return {
    id: "skills-link",
    title: ".claude/skills symlink",
    status: ok ? "pass" : "fail",
    detail: ok
      ? ".claude/skills -> ../.agents/skills"
      : ".claude/skills is not a symlink to ../.agents/skills",
    ...(ok
      ? {}
      : {
          fix: "Run `git config core.symlinks true` and re-checkout the file: rm -rf .claude/skills && git checkout -- .claude/skills",
        }),
  };
}

function checkGitHooks(env: DoctorEnv): Check {
  const hooksPath = env.exec("git", ["config", "--get", "core.hooksPath"]);
  const hooksVal = hooksPath.stdout.trim();
  const ok = hooksPath.status === 0 && hooksVal === ".githooks";
  let detail: string;
  if (ok) detail = "core.hooksPath is .githooks";
  else if (hooksPath.status === 0 && hooksVal !== "") {
    detail = `core.hooksPath is "${hooksVal}", expected ".githooks"`;
  } else detail = "core.hooksPath is not set (.githooks are inactive)";
  return {
    id: "git-hooks",
    title: "Git branch-safety hooks",
    status: ok ? "pass" : "fail",
    detail,
    ...(ok ? {} : { fix: "node .githooks/install.mjs --force" }),
  };
}

function checkRemotes(env: DoctorEnv): Check {
  const remotes = env.exec("git", ["config", "--get-regexp", "^remote\\..+\\.url$"]);
  const upstream = findUpstream(remotes.stdout);
  let detail: string;
  if (upstream === null) detail = `no remote points to github.com/capybara-hq/${REPO}`;
  else if (upstream.fork) detail = `fork clone; upstream is "${upstream.remote}"`;
  else detail = 'main repository; upstream is "origin"';
  return {
    id: "remotes",
    title: "Upstream remote",
    status: upstream !== null ? "pass" : "fail",
    detail,
    ...(upstream === null
      ? { fix: `git remote add upstream https://github.com/capybara-hq/${REPO}.git` }
      : {}),
  };
}

function checkGitIdentity(env: DoctorEnv): Check {
  const name = env.exec("git", ["config", "user.name"]);
  const email = env.exec("git", ["config", "user.email"]);
  const ok =
    name.status === 0 &&
    name.stdout.trim() !== "" &&
    email.status === 0 &&
    email.stdout.trim() !== "";
  return {
    id: "git-identity",
    title: "Git identity",
    status: ok ? "pass" : "fail",
    detail: ok
      ? `${name.stdout.trim()} <${email.stdout.trim()}>`
      : "git user.name or user.email is not set",
    ...(ok
      ? {}
      : {
          fix: 'git config --global user.name "Your Name" && git config --global user.email "you@example.com"',
        }),
  };
}

function checkGh(env: DoctorEnv): Check {
  const ghVersion = env.exec("gh", ["--version"]);
  const ghAuth = ghVersion.status === 0 ? env.exec("gh", ["auth", "status"]) : null;
  const ok = ghAuth !== null && ghAuth.status === 0;
  let detail: string;
  if (ghAuth === null) detail = "gh not installed";
  else if (ok) detail = "gh is authenticated";
  else detail = "gh is not logged in";
  return {
    id: "gh",
    title: "GitHub CLI logged in",
    status: ok ? "pass" : "warn",
    detail,
    ...(ok
      ? {}
      : {
          fix:
            ghAuth === null
              ? "Install the GitHub CLI (https://cli.github.com), then run `gh auth login`."
              : "gh auth login",
        }),
  };
}

export function runDoctor(env: DoctorEnv): Check[] {
  return [
    checkNode(env),
    checkPnpm(env),
    checkDeps(env),
    checkSkillsLink(env),
    checkGitHooks(env),
    checkRemotes(env),
    checkGitIdentity(env),
    checkGh(env),
  ];
}

/** Prints the checks (human-readable or the JSON contract) and returns the exit code: 0 iff no `fail`. */
export function printReport(checks: Check[], json: boolean): number {
  const ok = checks.every((c) => c.status !== "fail");
  if (json) {
    console.log(JSON.stringify({ ok, checks }, null, 2));
    return ok ? 0 : 1;
  }
  for (const c of checks) {
    console.log(`${c.status.toUpperCase().padEnd(4)} ${c.title}: ${c.detail}`);
    if (c.fix !== undefined) console.log(`     fix: ${c.fix}`);
  }
  const count = (s: CheckStatus) => checks.filter((c) => c.status === s).length;
  console.log(
    `\n${ok ? "OK" : "NOT OK"}: ${count("pass")} passed, ${count("fail")} failed, ${count("warn")} warnings, ${count("skip")} skipped`,
  );
  return ok ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]+$/, "");
  const env: DoctorEnv = {
    root,
    exec(cmd, args) {
      const r = spawnSync(cmd, args, {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      return { status: r.status ?? 1, stdout: r.stdout ?? "" };
    },
    readFile(relPath) {
      try {
        return readFileSync(join(root, relPath), "utf8");
      } catch {
        return null;
      }
    },
    isSymlinkTo(relPath, target) {
      try {
        const p = join(root, relPath);
        return lstatSync(p).isSymbolicLink() && readlinkSync(p).replaceAll("\\", "/") === target;
      } catch {
        return false;
      }
    },
    nodeVersion: process.version,
  };

  const args = process.argv.slice(2);
  const json = args.includes("--json");
  let checks = runDoctor(env);
  if (args.includes("--fix")) {
    let fixed = false;
    if (
      checks.some((c) => c.id === "pnpm" && c.status === "pass") &&
      checks.some((c) => c.id === "deps" && c.status === "fail")
    ) {
      console.error("Running pnpm install ...");
      spawnSync("pnpm", ["install"], { cwd: root, stdio: ["ignore", json ? 2 : 1, 2] });
      fixed = true;
    }
    if (checks.some((c) => c.id === "git-hooks" && c.status === "fail")) {
      console.error("Installing Git hooks (.githooks) ...");
      spawnSync(process.execPath, [".githooks/install.mjs", "--force"], {
        cwd: root,
        stdio: ["ignore", json ? 2 : 1, 2],
      });
      fixed = true;
    }
    if (fixed) checks = runDoctor(env);
  }
  process.exitCode = printReport(checks, json);
}
