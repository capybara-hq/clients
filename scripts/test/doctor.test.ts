import { afterEach, describe, expect, it, vi } from "vitest";
import { type DoctorEnv, findUpstream, printReport, runDoctor } from "../doctor.ts";

function fakeEnv(overrides: Partial<DoctorEnv> = {}): DoctorEnv {
  return {
    root: "/repo",
    nodeVersion: "v24.10.0",
    readFile: (p) =>
      p === "pnpm-lock.yaml" || p === "node_modules/.pnpm/lock.yaml" ? "lock" : null,
    isSymlinkTo: (p, t) => p === ".claude/skills" && t === "../.agents/skills",
    exec(cmd, args) {
      const key = `${cmd} ${args.join(" ")}`;
      if (key === "pnpm --version") return { status: 0, stdout: "10.34.3\n" };
      if (key === "git config --get core.hooksPath") return { status: 0, stdout: ".githooks\n" };
      if (key.startsWith("git config --get-regexp")) {
        return {
          status: 0,
          stdout: "remote.origin.url https://github.com/capybara-hq/clients.git\n",
        };
      }
      if (key === "git config user.name") return { status: 0, stdout: "Dev\n" };
      if (key === "git config user.email") return { status: 0, stdout: "dev@example.com\n" };
      if (key === "gh --version") return { status: 0, stdout: "gh version 2.65.0\n" };
      if (key === "gh auth status") return { status: 0, stdout: "Logged in\n" };
      return { status: 1, stdout: "" };
    },
    ...overrides,
  };
}

describe("findUpstream", () => {
  it("prefers origin when multiple remotes point to capybara-hq/clients", () => {
    const raw = [
      "remote.upstream.url git@github.com:capybara-hq/clients.git",
      "remote.origin.url https://github.com/capybara-hq/clients.git",
    ].join("\n");
    expect(findUpstream(raw)).toEqual({ remote: "origin", fork: false });
  });

  it("identifies a fork clone when upstream points to capybara-hq/clients", () => {
    const raw = [
      "remote.origin.url git@github.com:someone/clients.git",
      "remote.upstream.url ssh://git@github.com/capybara-hq/clients/",
    ].join("\n");
    expect(findUpstream(raw)).toEqual({ remote: "upstream", fork: true });
  });
});

describe("runDoctor", () => {
  it("passes when every check is healthy", () => {
    const checks = runDoctor(fakeEnv());
    expect(checks.every((c) => c.status === "pass")).toBe(true);
  });

  it("reports failures for old node, missing hooks, and mismatched lockfile, and warns on unauthenticated gh", () => {
    const base = fakeEnv();
    const checks = runDoctor(
      fakeEnv({
        nodeVersion: "v20.11.0",
        readFile: (p) => (p === "pnpm-lock.yaml" ? "new" : "old"),
        exec(cmd, args) {
          if (cmd === "git" && args[2] === "core.hooksPath") return { status: 1, stdout: "" };
          if (cmd === "gh" && args[0] === "auth") return { status: 1, stdout: "" };
          return base.exec(cmd, args);
        },
      }),
    );
    const byId = Object.fromEntries(checks.map((c) => [c.id, c.status]));
    expect(byId.node).toBe("fail");
    expect(byId.deps).toBe("fail");
    expect(byId["git-hooks"]).toBe("fail");
    expect(byId.gh).toBe("warn");
  });
});

describe("printReport", () => {
  afterEach(() => vi.restoreAllMocks());

  it("emits the JSON contract and returns 0 when only warnings are present", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const code = printReport(
      [
        { id: "node", title: "Node.js >= 24", status: "pass", detail: "found v24.10.0" },
        { id: "gh", title: "GitHub CLI logged in", status: "warn", detail: "gh is not logged in" },
      ],
      true,
    );
    expect(code).toBe(0);
    const parsed = JSON.parse(log.mock.calls[0]?.[0] as string);
    expect(parsed.ok).toBe(true);
    expect(parsed.checks).toHaveLength(2);
  });
});
