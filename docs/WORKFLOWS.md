# Integration recipes

[Overview](../README.md) · [API](./API.md) · [Troubleshooting](./EVIDENCE.md)

## Start with the checkout example

After installing dependencies in a source checkout, run the following from the repository root.

```sh
npm ci
npx playwright install chromium
npm run build
node dist/cli.js run --root examples/checkout -- --config examples/checkout/playwright.config.ts
```

The example imports a second script only after clicking **Buy**. Its result should show one document and two scripts. Change `button.disabled = false` to `true` in the example's `main.js` and the application assertion will fail against the correct build. Restore the line after experimenting.

## Adopt in an existing project

1. Run `npx playwright-worktree doctor` from the directory containing the Playwright configuration. Decide if the native busy-port check already solves the problem.
2. Install the package as a development dependency. Wrap the final config with `withWorktree` and switch the shared browser fixture to `playwright-worktree/test`.
3. Navigate using `page.goto('./')` or another relative address. A leading slash discards any nested base path. Avoid hard-coded ports.
4. Choose one Chromium project to start. Try `npx playwright-worktree run --mode warn -- --project=chromium` on a disposable environment. Inspect all warnings. Then remove `--mode warn` to make verification mandatory.
5. Keep `.playwright-worktree/` out of source control. Add a script such as `"test:verified": "playwright-worktree run -- --project=chromium"` to your package.

The wrapper takes over the entire Playwright `webServer` option for the managed run. If that option starts an API or database too, move those services to a separate setup step and provide their endpoints using your normal environment variables. A production Vite build may embed its API URL during compilation. The static preview does not implement a Vite development proxy.

## Existing fixtures

Build on the supplied test object when you own the shared fixtures.

```ts
import { test as guarded, expect } from 'playwright-worktree/test';

export const test = guarded.extend<{ openStore: () => Promise<void> }>({
  openStore: async ({ page }, use) => {
    await use(async () => {
      await page.goto('./');
    });
  },
});
export { expect };
```

If your project already exports a customized Playwright test, use Playwright's fixture composition.

```ts
import { test as existing } from './existing-fixtures';
import { mergeTests, test as guarded } from 'playwright-worktree/test';

export const test = mergeTests(existing, guarded);
```

Ensure both sets of fixtures use the same Playwright installation and do not define conflicting fixture names. The guard observes the built-in context, including its top-level pages. A separate context created with `browser.newContext()` needs its own [observer](./API.md#optional-imports). Keep tests that do not exercise a page in separate projects.

## Use an existing Vite build

When the build runs in a different CI job, add a plugin to your existing `vite.config.mts`. Enable it only for builds that should carry a marker.

```ts
import { defineConfig } from 'vite';
import { worktreePlugin } from 'playwright-worktree/vite';

export default defineConfig({
  plugins: process.env.E2E_ARTIFACT ? [worktreePlugin({ manifestPath: 'evidence/expected.json' })] : [],
});
```

Set `E2E_ARTIFACT=1` in the build job. Run `vite build` as usual. The plugin path is relative to the Vite root and defaults to `.playwright-worktree/manifest.json`. The plugin adds an HTML marker and records the files written by Vite. Subsequent HTML rewrites or asset changes can invalidate the reference. The CLI's fresh build supplies its own marker and skips a configured instance of this plugin.

Upload the site and reference as distinct CI artifacts. Never fetch the expected manifest from the preview under test. When a job deploys a preview, carry the manifest from that same build into the verification job.

## GitHub Actions

This example assumes the application has the dependency, config wrapper and guarded specs committed. Each job receives a separate checkout. The build job compiles exactly once. Monitor the preflight and browser results in the uploaded JSON reports.

```yaml
name: Verify the shipped build
on: [pull_request]
permissions:
  contents: read
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 24
          cache: npm
      - run: npm ci
      - run: npx playwright-worktree build --out-dir site --manifest expected.json
      - uses: actions/upload-artifact@v7
        with:
          name: site
          path: site/
      - uses: actions/upload-artifact@v7
        with:
          name: reference
          path: expected.json
  test:
    needs: build
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 24
          cache: npm
      - run: npm ci
      - run: npx playwright install --with-deps chromium
      - uses: actions/download-artifact@v8
        with:
          name: site
          path: site
      - uses: actions/download-artifact@v8
        with:
          name: reference
      - run: npx playwright-worktree run --dir site --manifest expected.json --report-dir evidence -- --project=chromium
      - uses: actions/upload-artifact@v7
        if: always()
        with:
          name: build-evidence
          path: |
            evidence/*/preflight.json
            evidence/*/browser.json
            evidence/*/summary.json
            evidence/*/receipt.json
```

For hosted previews, replace `--dir site` with `--url` and the actual final deployment URL. Keep the independent reference. The preflight uses Node's built-in HTTP client without the browser's login state. A preview must expose the expected HTML and its entry scripts to that client. Use a protected, network-accessible test environment if your production site requires authentication.

## Worktrees, agents and monorepos

For separate task expectations, see [Codex and Claude Code](TASKS.md#codex-and-claude-code) and [GitHub Actions with a portable pin](TASKS.md#github-actions).

Each execution makes its own output directory and requests a loopback port directly from the OS. There is no check-then-bind race. Fresh builds receive unique identifiers even for two uncommitted changes on the same Git commit. Git itself is optional for everyday use.

```sh
npx playwright-worktree run --root apps/store -- --config apps/store/playwright.config.ts --project=chromium
```

Run the above command independently from each checkout. The Vite root selects the frontend. The Playwright config path is resolved from the shell's working directory. Install the runner where the command is invoked. Avoid one shared mutable `dist` or reference file across simultaneous build jobs.

The selected URL is also exposed to the child process as `PLAYWRIGHT_TEST_BASE_URL`. Existing scripts that read it can use the same destination. Configure custom reporters to use distinct paths. Standard HTML, JSON, JUnit and blob output is redirected to each run's report directory.

## Local development and HMR

Keep using the native Playwright command for fast development loops that rely on a live dev server. The managed run verifies immutable static output. Its marker changes for every fresh build, so a hot-reloaded document is outside its contract. Running the doctor does not modify any files.
