# AGENTS.md

Capybara clients: the official Capybara desktop app (Electron, macOS first) and the mobile app shell.
Both are thin shells: they load a deployment's own web app and sign in through the system browser.
They connect, show and manage no local devices (maintainer decision 2026-11-23: local devices are
connected only with the `capybara-device` program). TypeScript, pnpm monorepo, Apache-2.0.

The design lives in `capybara-hq/core` (sibling `../core` when checked out locally), not here: the
plan is [`docs/superpowers/plans/2026-11-19-desktop-client.md`](https://github.com/capybara-hq/core/blob/main/docs/superpowers/plans/2026-11-19-desktop-client.md)
and the spec is [`docs/superpowers/specs/2026-11-07-desktop-client-design.md`](https://github.com/capybara-hq/core/blob/main/docs/superpowers/specs/2026-11-07-desktop-client-design.md)
(the spec wins over the plan).
Skills in `.agents/skills/` (`onboarding`, `contributing`, `reviewing-prs`) are synced from
`capybara-hq/.github`: edit them there.

## Repository map

| Path             | What it is                                                                                    |
| ---------------- | --------------------------------------------------------------------------------------------- |
| `packages/shell` | `@capybara-hq/shell` (private): pure logic and the i18n catalog (zh, en); no Electron imports |
| `apps/desktop`   | `@capybara-hq/desktop` (private): the Electron app; `brand.ts` is the only brand file         |
| `apps/mobile`    | `@capybara-hq/mobile` (private): the Capacitor app with its iOS and Android projects          |

## Rules

- Depend on published npm packages only for Capybara core packages (`@capybara-hq/plugin-sdk`, an
  exact version) and Electron: never the kernel, never
  `@capybara-hq/design`, never a `workspace:` / `file:` / `link:` reference or a path into a core
  checkout. Packages of this repository link to each other with `workspace:*`.
- Main-process modules take their Electron objects as parameters, so they test without Electron.
- Tests: `pnpm test` (vitest) from the root; no fixed sleeps, no per-test timeouts.
- Readability and file size: `pnpm lint` runs strict zero-warning Biome (`--error-on-warnings`,
  including `noExcessiveCognitiveComplexity <= 25`, `noNestedTernary`, `noExplicitAny`,
  `noNonNullAssertion`, unused checks); `pnpm check:code-size` caps non-test source files at 800
  lines with a downward-only baseline ratchet in `scripts/code-size-baseline.json` (do not grow
  baselined files, and tighten or remove stale entries when shrinking).
- Before pushing, run `pnpm verify --fast` (`pnpm exec vitest run <path>` for a single test file);
  CI on the PR is the merge gate, the full `pnpm verify` is optional.
- English for code, comments, identifiers and commit messages. UI text goes through the shell i18n
  catalog; the zh copy says 平台 / 智能体 / 设备 / 本机, never 企业 or the Latin word `agent`.
- Mobile: `apps/mobile/brand.ts` is the only brand file; native code namespaces are fixed (Swift
  module `App`, Kotlin package `com.capybarahq.shell`). Capacitor's bridge never reaches a profile
  WebView.
- Mobile: the Shell capabilities reach only the top frame at the deployment's exact origin (the
  gate, mobile spec section 5.3); a change to it needs the spec's spike rulings in mind
  ([mobile app design](https://github.com/capybara-hq/core/blob/main/docs/superpowers/specs/2026-11-20-mobile-app-design.md)).
  Change `brand.ts` only with `apply-brand` and commit the output (`check:brand` fails on drift).
- Tests never touch the real Keychain, real login items or launchd; use injected fakes.

## Commands

```bash
pnpm install
pnpm lint             # biome check --error-on-warnings .
pnpm typecheck        # tsc -b plus the test files
pnpm test             # vitest run
pnpm check:i18n       # the zh and en catalogs have the same keys and placeholders
pnpm check:code-size  # non-test source files <= 800 lines (ratchet in scripts/code-size-baseline.json)
pnpm e2e              # builds the desktop app and runs the Playwright smoke (apps/desktop/e2e)
pnpm verify --fast    # the local check before pushing: lint, i18n, brand, code-size, typecheck, tests (--json);
                     # CI on the PR (ci-ok) also runs the macOS / native tests it needs and is the gate
pnpm verify      # optional: --fast plus the desktop e2e smoke
pnpm doctor:env  # check environment (--json, --fix; use pnpm -s for clean JSON)
pnpm wt:new <branch>   # start a task worktree (`pnpm wt:prune` cleans merged ones)
pnpm changeset   # a version note for an app or package

# The mobile app (apps/mobile; a fork: docs/fork-guide.md)
pnpm --filter @capybara-hq/mobile apply-brand    # write native identifiers, icons and splash from brand.ts
pnpm --filter @capybara-hq/mobile check:brand    # fail when they drift from brand.ts
pnpm --filter @capybara-hq/mobile test:ios       # native unit tests (also test:ios:ui, test:android)

# The desktop app (from the root)
node apps/desktop/node_modules/electron/install.js   # once: the Electron binary (installs skip it)
pnpm --filter @capybara-hq/desktop dev           # build, then run Electron on the unpackaged app
pnpm --filter @capybara-hq/desktop dist --mac --publish never   # an unsigned local package

# The mobile app (Xcode, JDK 21 and the Android SDK; Gradle only through the wrapper)
pnpm --filter @capybara-hq/mobile sync              # build the local pages, then cap sync
pnpm --filter @capybara-hq/mobile test:ios          # XCTest (AppTests) on an iPhone simulator
pnpm --filter @capybara-hq/mobile test:ios:ui       # XCUITest (AppUITests)
pnpm --filter @capybara-hq/mobile test:ios:all      # both, from one build-for-testing
pnpm --filter @capybara-hq/mobile test:android      # JVM unit tests (after build + cap sync)
pnpm --filter @capybara-hq/mobile test:android:device   # instrumented tests on a running emulator
apps/mobile/scripts/android-device-test.sh           # the same as CI runs it (diagnostics on failure)
```

## Work and commits

- Changes reach `main` only through pull requests; the required statuses are `ci-ok` and
  `issue-linked`. Open a PR as a draft while it is still changing: drafts run no CI, and marking
  the PR ready starts it.
- CI on a PR runs lint, typecheck, the Linux tests and commitlint always; the macOS tests, the
  desktop e2e smoke and the native iOS / Android suites only when `scripts/ci-plan.ts` finds a
  changed file they cover (an unknown path, a root config file or `ci.yml` runs them all). A new
  directory or file kind gets a rule there, with a test. Pushes to `main` run everything.
- Work in a worktree under `.worktrees/<dir>` (`pnpm wt:new <branch>`; after merge,
  `pnpm wt:rm <branch>` or `pnpm wt:prune`); the main checkout stays on `main`, enforced for all
  agents by `.githooks/` (`core.hooksPath`).
- Conventional Commits (checked by commitlint), body lines at most 100 characters. Apps are versioned
  by changesets (private packages are versioned, never published to npm).
