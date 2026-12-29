# playwright-worktree

[![Version](https://img.shields.io/npm/v/playwright-worktree.svg?label=version&color=2563eb)](https://www.npmjs.com/package/playwright-worktree)
[![Monthly npm downloads](https://img.shields.io/npm/dm/playwright-worktree.svg?label=downloads&color=0f766e)](https://www.npmjs.com/package/playwright-worktree)
[![Tests](https://img.shields.io/github/actions/workflow/status/D2ubleAA/playwright-worktree/ci.yml?branch=main&label=tests)](https://github.com/D2ubleAA/playwright-worktree/actions/workflows/ci.yml)
[![ISC license](https://img.shields.io/npm/l/playwright-worktree.svg?label=license&color=6554c0&style=flat)](https://github.com/D2ubleAA/playwright-worktree/blob/main/LICENSE)

**Stop Playwright tests from passing against the wrong build.**

Zero runtime dependencies. Run end-to-end tests in **parallel Git worktrees** without sharing a port or a report directory. Verify the HTML and JavaScript Chromium actually receives against your **Vite build**, locally or on a **CI preview deployment**.

```sh
npx playwright-worktree demo
```

```text
FALSE PASS  Expected B, reused A. The Buy button is enabled on A.
BLOCKED     The build marker belongs to A. B was never tested.
REAL FAIL   B is isolated and verified. Its Buy button is disabled.
PASS        C is verified. The corrected Buy button is enabled.
BLOCKED     C still has the right HTML, but its JavaScript now comes from A.
```

The demo runs a disposable checkout on loopback. **Node.js 22.12+ is the only requirement.** No project setup, browser download, account or telemetry. Add `--browser` to try the same checkout in Chromium with Playwright installed.

[Quick start](#quick-start) · [CI previews](#build-once-test-the-same-artifact-in-ci) · [Runnable example](https://github.com/D2ubleAA/playwright-worktree/tree/main/examples/checkout) · [CLI and API](https://github.com/D2ubleAA/playwright-worktree/blob/main/docs/API.md) · [Troubleshooting](https://github.com/D2ubleAA/playwright-worktree/blob/main/docs/EVIDENCE.md)

## Could your tests be running against another branch?

With `reuseExistingServer: !process.env.CI`, Playwright can reuse a local server that another developer, worktree or coding agent left running. Even on a free port, `vite preview` can serve yesterday's `dist`.

Run a read-only check from your project root.

```sh
npx playwright-worktree doctor
```

The doctor scans your Playwright configuration and package scripts without executing them. It flags fixed ports, server reuse and preview commands that lack a visible build step. It marks computed options for review.

| What goes wrong                                | What catches it                                                                                         |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Two worktrees try to share the same port       | Each local run binds its own OS-assigned port and owns its preview.                                     |
| A preview serves an old `dist` directory       | The preflight compares the build marker and exact HTML before starting Playwright.                      |
| A script URL still serves an older file        | The browser fixture checks the bytes received for same-origin scripts, including observed lazy imports. |
| Tests accidentally use a hard-coded URL        | The fixture flags navigation to another origin or outside the build's base path.                        |
| A retry passes after an earlier build mismatch | The reporter keeps evidence from every executed attempt.                                                |

If a busy port is the only issue, [Playwright's `reuseExistingServer: false`](https://playwright.dev/docs/test-webserver) can solve it. Use this package when you need to verify **which build** answered.

## Quick start

Already using Playwright Test and Vite? Add one development dependency.

```sh
npm install -D playwright-worktree
```

For a new setup, install `@playwright/test` and `vite` as development dependencies and run `npx playwright install chromium`. The current integration targets static Vite 7 and 8 applications and Playwright Test 1.56.1 or later in the 1.x series.

### 1. Wrap your Playwright config

Keep your existing settings inside `defineConfig`. Wrap the exported configuration in `playwright.config.ts`.

```ts
import { defineConfig } from '@playwright/test';
import { withWorktree } from 'playwright-worktree';

export default withWorktree(
  defineConfig({
    testDir: './tests',
    projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
    reporter: [['list'], ['html', { open: 'never' }]],
  }),
);
```

During a managed run the wrapper replaces `webServer`, sets `baseURL`, isolates standard report directories and blocks service workers. Native `playwright test` keeps your configuration. If `webServer` also starts an API, [provision it separately](https://github.com/D2ubleAA/playwright-worktree/blob/main/docs/WORKFLOWS.md#adopt-in-an-existing-project).

### 2. Change the test import

```diff
- import { test, expect } from '@playwright/test';
+ import { test, expect } from 'playwright-worktree/test';
```

Use a relative URL so each run reaches its own preview. If you have [custom fixtures](https://github.com/D2ubleAA/playwright-worktree/blob/main/docs/WORKFLOWS.md#existing-fixtures), make the change once in the shared fixture module.

```ts
test('a shopper can buy', async ({ page }) => {
  await page.goto('./');
  await expect(page.getByRole('button', { name: 'Buy' })).toBeEnabled();
});
```

### 3. Run your browser tests

```sh
npx playwright-worktree run
```

The CLI builds into a fresh temporary directory, starts the preview, checks it, runs Playwright and closes its own server. Run the same command in another worktree at the same time. Even two checkouts at the same Git commit get distinct build IDs.

Pass filters and project options after `--`.

```sh
npx playwright-worktree run -- --project=chromium --grep "checkout"
```

## Build once, test the same artifact in CI

```sh
npx playwright-worktree build --out-dir ./dist-e2e --manifest ./expected.json
npx playwright-worktree run --dir ./dist-e2e --manifest ./expected.json
```

Use a new or empty output directory. Keep `expected.json` with the original build job, outside the served site. Already using `vite build`? The [Vite plugin](https://github.com/D2ubleAA/playwright-worktree/blob/main/docs/WORKFLOWS.md#use-an-existing-vite-build) produces the reference during that build.

For a deployed preview, use the final URL including the base path. The HTTP check works with Node alone. The second command adds real browser evidence.

```sh
npx playwright-worktree verify --url https://preview.example.com/ --manifest ./expected.json --json
npx playwright-worktree run --url https://preview.example.com/ --manifest ./expected.json
```

[Copy a GitHub Actions workflow](https://github.com/D2ubleAA/playwright-worktree/blob/main/docs/WORKFLOWS.md#github-actions) · [Use a monorepo or multiple agents](https://github.com/D2ubleAA/playwright-worktree/blob/main/docs/WORKFLOWS.md#worktrees-agents-and-monorepos)

## Verify CSS from the same build

When an old stylesheet could hide a checkout button, run `npx playwright-worktree run --stylesheets`. The preflight compares same-origin stylesheet links with the build manifest. The browser guard also checks stylesheets loaded during the test. A different file at the expected URL reports `STYLESHEET_CHANGED`.

Use `--stylesheets` on `verify` for preflight only, or pass `stylesheets: true` to `verify()` and `observeContext()`. The default remains HTML and JavaScript. External stylesheets are outside the check.

## What do I need to install?

| Command  | Purpose                                        | Requirements beyond Node.js                               |
| -------- | ---------------------------------------------- | --------------------------------------------------------- |
| `demo`   | Reproduce an accidental pass and four controls | None in HTTP mode                                         |
| `doctor` | Inspect local test configuration               | None                                                      |
| `verify` | Check a preview against an existing manifest   | None                                                      |
| `build`  | Stamp a new build and save a reference         | Vite                                                      |
| `run`    | Run an isolated, verified browser suite        | Playwright Test and Chromium, plus Vite for a fresh build |

**Zero runtime dependencies.** Installing `playwright-worktree` alone installs only this package. Vite and Playwright are optional peers. The standalone commands use Node's built-in APIs.

## Read the evidence

Each run writes to `.playwright-worktree/<run-id>/`. Start with `summary.json`, then open `preflight.json` or `browser.json` for details. Each guarded test also attaches `playwright-worktree.json` to its Playwright result.

- **Verified** means the observed main documents and in-scope scripts matched the reference. Application assertions can still fail.
- **Mismatch** identifies a different build, wrong destination or changed resource.
- **Unverified** identifies missing evidence, such as a blocked entry script or a spec without the fixture.

Strict mode blocks mismatches and incomplete verification. Use `run --mode warn` to evaluate coverage in a disposable environment. Keep API-only tests separate.

### Coverage limits

The reference must come from the intended build. HTML must be byte-identical after transfer decoding. The guard checks top-level documents and observed first-party scripts in the monitored browser context. Backend data, iframes, third-party scripts and resources loaded after teardown are outside its scope. Browser checks can finish after scripts execute. Use a safe test environment.

[Error codes and coverage](https://github.com/D2ubleAA/playwright-worktree/blob/main/docs/EVIDENCE.md) · [TypeScript API](https://github.com/D2ubleAA/playwright-worktree/blob/main/docs/API.md) · [Report an issue](https://github.com/D2ubleAA/playwright-worktree/issues) · [Contributing](https://github.com/D2ubleAA/playwright-worktree/blob/main/CONTRIBUTING.md) · [Changelog](https://github.com/D2ubleAA/playwright-worktree/blob/main/CHANGELOG.md)

Independent ISC-licensed project by [AlexGF](https://github.com/D2ubleAA). Unaffiliated with Microsoft and the Vite team.
