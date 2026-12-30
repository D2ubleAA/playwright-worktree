# Command and API reference

[Overview](../README.md) · [Recipes](./WORKFLOWS.md) · [Evidence](./EVIDENCE.md)

## Runtime

The package has zero runtime dependencies. Installing the tarball by itself adds a single package to a clean consumer project. The release checks verify that invariant with a fresh npm lockfile.

Use Node.js 22.12 or later. The package ships ESM JavaScript with TypeScript declarations. Modern Node can also load the synchronous exports with `require()`. The CLI uses your local tools. Vite and Playwright Test are optional peers. Install compatible versions where you execute the relevant commands.

| Operation                                                         | Local requirements                 |
| ----------------------------------------------------------------- | ---------------------------------- |
| `doctor`, `demo`, `verify`, `snapshot`, `receipt`, `startPreview` | Node.js                            |
| `demo --browser`                                                  | Playwright Test and Chromium       |
| `build`, `worktreePlugin`                                         | Vite 7 or 8                        |
| Fresh `run`                                                       | Vite, Playwright Test and Chromium |
| `run --dir` or `run --url`                                        | Playwright Test and Chromium       |

The CI matrix covers Node 22, 24 and 26 with Vite 8 and Playwright Test 1.66. The declared Playwright peer range starts at 1.56.1. Install the matching browser after changing Playwright versions.

## CLI

Run `npx playwright-worktree --help` for the installed version's options. `--version` prints the package version. Use `--` before Playwright options.

### demo

```sh
npx playwright-worktree demo
npx playwright-worktree demo --browser --json
```

Starts three disposable loopback servers. The default control reads the example button state from static HTML. The browser option uses Chromium for the button assertions. Both run the real HTTP verifier, including a deliberate script replacement. The command succeeds when the expected good and bad cases all occur.

Add `--inputs` to demonstrate a complete build and manifest swap. The task compares a separately captured generated input with the delivered build.

### snapshot

```sh
npx playwright-worktree snapshot --input src/main.ts --input src/generated.ts --output task.json
npx playwright-worktree snapshot --manifest build.json --output artifact-pin.json
```

Select at least one file or pin a trusted manifest. These choices can be combined. `--output` must be a new file. Use `--task-id UUID` for a caller-assigned job or accept the generated UUID. The default private recipe retains relative input names. `--portable` removes the recipe.

`snapshot`, `build`, a fresh `run` and commands using `--require-local-inputs` to sample a checkout accept these input options.

| Option          | Meaning                                                                                 |
| --------------- | --------------------------------------------------------------------------------------- |
| `--input PATH`  | Repeat for every regular file relative to `--root`. The CLI never expands a glob.       |
| `--git`         | Include HEAD. Requires an input file and Git.                                           |
| `--checkout`    | Bind the input selection to the local real root directory.                              |
| `--revision ID` | Include a caller-assigned, non-secret config revision. Repeat this value at build time. |

### Task verification and receipts

`run`, `verify` and `receipt` accept `--expect FILE` and `--require-inputs`. A fresh `run` reuses a local snapshot's recipe. Repeat input options explicitly for a portable snapshot. `--dir` and `--url` compare the evidence captured when building. They never substitute source files from the runner. `run` and `receipt` also accept `--task-id UUID`.

```sh
npx playwright-worktree receipt --file receipt.json --expect task.json --require-inputs --json
```

Pass `--digest HEX` to check an independently retained receipt digest. The command exits 0 for an accepted run and 2 for a rejection or invalid file. For a well-formed record, `--json` prints `{ ok, receipt }`. See the [complete receipt contract](TASKS.md#what-a-receipt-proves).

### Local input checks

`verify` and `run` accept `--require-local-inputs --expect FILE [--root DIR]`. Add `--local-each-attempt` to `run` for separate readings before and after each Playwright attempt. Both flags on `receipt` require saved evidence and never sample files. See [local checks and schema 2](LOCAL.md).

### doctor

This command uses a focused source scanner for common Playwright options. It skips comments, quoted examples and regular expressions. It cannot resolve imports, execute conditionals or validate all JavaScript and TypeScript syntax.

```sh
npx playwright-worktree doctor --root apps/store --config playwright.config.ts --json --fail-on-risk
```

Parses JavaScript or TypeScript without evaluating it. The optional config path is relative to the selected root. The default lookup tries `playwright.config` with `.ts`, `.js`, `.mts`, `.mjs`, `.cts` and `.cjs` extensions, in that order. The review examines simple object properties, package scripts, preview commands, fixed ports, reuse and base URLs. It recognizes direct calls to `withWorktree`.

The report separates risks from items for manual review. With `--fail-on-risk`, a risk returns exit code 2. A review item alone leaves exit code 0. Dynamic logic, imported objects, shell programs and separate pipeline steps may hide a prerequisite or produce a false alarm. Comments and string contents are not evaluated. This check is advisory.

### build

```sh
npx playwright-worktree build --root apps/store --out-dir ./artifacts/site --manifest ./artifacts/expected.json
```

Loads the trusted project's Vite configuration and performs a production build. Optionally select `--vite-config FILE`. All build command paths are relative to the current working directory. The output must be new or empty. Place the manifest outside it. A previous valid worktree manifest can be replaced. Unrelated existing files are rejected.

The default managed build stamps an opaque ID into the HTML through Vite. Its reference contains the base path and SHA-256 checksums of the files in the static output. Avoid build watch mode, library mode, SSR and unrelated output directories. Configure one static client build with an `index.html` entry. Use a same-origin base such as `/` or `/shop/`.

### verify

```sh
npx playwright-worktree verify --url https://preview.example.com/shop/ --manifest ./expected.json --timeout 15000 --json
```

Loads the reference, requests the document and compares its identity and exact bytes. For a matching document, it checks the first-party entry scripts declared in that HTML. The URL must point to the final HTML response, with the correct scheme, host, port and base. HTTP redirects, authentication challenges and unreadable responses are unverified. Embedded credentials are rejected. The timeout covers the whole preflight. There is no browser stage in this command.

### run

```sh
npx playwright-worktree run --root apps/store -- --config apps/store/playwright.config.ts
npx playwright-worktree run --dir ./artifacts/site --manifest ./artifacts/expected.json
npx playwright-worktree run --url https://preview.example.com/shop/ --manifest ./artifacts/expected.json
```

| Option               | Effect                                                                                                   |
| -------------------- | -------------------------------------------------------------------------------------------------------- |
| `--root DIR`         | Vite root for a fresh build. Playwright still runs in the current directory.                             |
| `--vite-config FILE` | Select a config for a fresh build.                                                                       |
| `--dir DIR`          | Serve an existing static build. Requires `--manifest`.                                                   |
| `--url URL`          | Test an existing HTTP(S) destination without launching a local preview. Requires `--manifest`.           |
| `--manifest FILE`    | Reference from an independent build job. Cannot be combined with a fresh build.                          |
| `--port N`           | Local preview only. Zero, the default, lets the OS allocate a port. A busy explicit port is an error.    |
| `--report-dir DIR`   | Parent of a new UUID folder for each run. Defaults to `.playwright-worktree`.                            |
| `--timeout MS`       | Positive integer for HTTP preflight, default 15000. Set Playwright timeouts separately.                  |
| `--stylesheets`      | Also compare same-origin CSS during preflight and browser observation. Available for `verify` and `run`. |
| `--mode strict`      | Default. Stop on bad preflight and require complete evidence for every executed attempt.                 |
| `--mode warn`        | Print identity warnings and preserve the ordinary test result. Use for evaluation in a safe environment. |
| `--`                 | Forward subsequent arguments to the local Playwright Test CLI, without a shell.                          |

The wrapper owns the output directory and reporter chain. Choose reporters in the configuration. The CLI rejects `--output`, `--reporter`, `--list`, `--ui`, `--ui-host`, `--ui-port`, `--last-failed`, `--only-changed` and `--merge-reports` passed through to Playwright. Use the native runner directly for these separate workflows.

A successful command exits 0. Ordinary Playwright failures retain their nonzero exit code when the target is verified. Usage errors, setup errors, missing reporter output and strict identity failures exit 2. If an attempted test fails before any evidence can be recorded, the guard may report incomplete evidence alongside that failure. Read the Playwright error as well.

## Library

The following example performs an independent HTTP check. Choose an empty output directory.

```ts
import { buildWorktree, startPreview, verify, message } from 'playwright-worktree';

const dir = 'artifacts/site';
const manifest = await buildWorktree({
  root: '.',
  outDir: dir,
  manifestPath: 'artifacts/expected.json',
});
const preview = await startPreview({ dir, manifest });
try {
  const evidence = await verify({ manifest, url: preview.url });
  if (evidence.status !== 'verified') throw new Error(message(evidence));
} finally {
  await preview.close();
}
```

| Export from `playwright-worktree`                                            | Contract                                                                         |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `doctor({ root?, config? }?)`                                                | Resolves a structured diagnosis.                                                 |
| `buildWorktree({ root?, outDir, manifestPath, viteConfig?, inputs? })`       | Writes the reference file and resolves its parsed manifest.                      |
| `readManifest(file)`                                                         | Reads and validates a reference JSON file.                                       |
| `validateManifest(value)`                                                    | Returns a typed manifest or throws for invalid schema, file paths or duplicates. |
| `startPreview({ dir, manifest, port? })`                                     | Resolves an object with `url` and asynchronous `close()`. Binds to 127.0.0.1.    |
| `verify({ manifest, url, timeout?, stylesheets?, expect?, requireInputs? })` | Returns HTTP evidence. Inspect `status` explicitly. Invalid inputs can throw.    |
| `message(evidence)`, `guidance`                                              | Human-readable diagnostics and the error-code dictionary.                        |
| `withWorktree(config)`                                                       | Applies managed settings to the final Playwright configuration.                  |

### Snapshot and receipt API

The root module also exports `InputOptions`, `Fingerprint`, `CapturedInputs`, `InputStatus`, `SnapshotOptions`, `Expectation`, `Comparison`, `Receipt` and `ReceiptChecks`. Set `inputs` to `{ files: ['src/main.ts'], git: true }` on `buildWorktree` or the Vite plugin. `checkout` and `revision` are optional.

| Function                                                    | Contract                                                                                                                                                                               |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fingerprintInputs(options, root?)`                         | Resolves a fingerprint of declared files. Defaults to the current directory.                                                                                                           |
| `compareInputs(expected?, actual?)`                         | Returns `match`, `mismatch`, `unknown` or `unstable`.                                                                                                                                  |
| `snapshot({root?, inputs?, manifest?, taskId?, portable?})` | Resolves a task expectation from inputs, a trusted manifest or both.                                                                                                                   |
| `writeExpectation(file, pin)`, `readExpectation(file)`      | Create a new private file or load a validated expectation asynchronously.                                                                                                              |
| `validateExpectation(value)`                                | Returns a checked expectation or throws.                                                                                                                                               |
| `manifestDigest(manifest)`, `expectationDigest(pin)`        | Compute portable digests of the relevant fields. The optional recipe is excluded from the task digest.                                                                                 |
| `compareExpectation(manifest, pin?)`                        | Returns `{ manifestDigest, reference, inputs }`. No HTTP request.                                                                                                                      |
| `validateReceipt(value)`                                    | Returns a structurally valid, internally consistent receipt or throws.                                                                                                                 |
| `verifyReceipt(value, checks?)`                             | Boolean verdict. Optional checks include `expect`, `requireInputs`, `requireLocalInputs`, `localEachAttempt`, `runId`, `taskId`, `receiptDigest`, `reportDigest` and `manifestDigest`. |

With `requireLocalInputs: true`, `verify` accepts a trusted `root` and `inputs` selection. Its result exposes the HTTP status in `preview`, the local readings in `local` and the overall result in `status`. For another operation, `withLocalInputs({ expect, root, inputs }, action)` returns a promise for `{ result, local }`. [Examples](LOCAL.md).

When `verify` receives `expect` or `requireInputs`, it checks that policy before sending HTTP requests. A mismatch or missing required evidence returns a non-verified result with zero documents. See [task examples and compatibility](TASKS.md).

### Optional imports

- `playwright-worktree/test` exports `test`, `expect`, `mergeTests`, `mergeExpects` and `observeContext`.
- `playwright-worktree/vite` exports `worktreePlugin({ manifestPath?, inputs? }?)`.
- `playwright-worktree/reporter` is installed automatically by `withWorktree` during managed runs. Its default export is reserved for that integration.

Use `observeContext` for existing browser harnesses. Install it before navigating, stop after the last relevant request, and keep the context open until it resolves. The function returns evidence. Your own code is responsible for failing the test and preserving the result.

```ts
import { chromium } from '@playwright/test';
import { readManifest, message } from 'playwright-worktree';
import { observeContext } from 'playwright-worktree/test';

const manifest = await readManifest('./expected.json');
const url = 'https://preview.example.com/';
const browser = await chromium.launch();
try {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const stop = observeContext(context, { manifest, url, stylesheets: true });
  const page = await context.newPage();
  await page.goto(url);
  const evidence = await stop();
  if (evidence.status !== 'verified') throw new Error(message(evidence));
} finally {
  await browser.close();
}
```
