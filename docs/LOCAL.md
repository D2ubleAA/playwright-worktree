# The preview is right. Which checkout did I just test?

A task asks for order 18. Chromium shows “Order confirmed 18”. Meanwhile a generator in the reviewer's worktree has written order 17. Both worktrees can have the same commit and a clean Git status. Rebuilding the preview from the reviewer's folder would destroy the evidence you want to compare.

Keep the task snapshot, the build and the current files separate. Thanks to [mattbaconz for reproducing this on Windows](https://github.com/openai/codex/discussions/71614#discussioncomment-20917551).

## Reproduce the mismatch

Run from the root of a fresh clone after `npm ci`, `npm run build` and `npx playwright install --only-shell chromium`. Use an empty working directory for evidence. The two example directories below are independent copies. The generated marker changes in just one.

```sh
node -e "const fs=require('node:fs'); for(const d of ['original','candidate']) fs.cpSync('examples/checkout','.playwright-worktree/demo/'+d,{recursive:true,errorOnExist:true,force:false})"
node dist/cli.js snapshot --root .playwright-worktree/demo/candidate --input main.js --input receipt.js --output .playwright-worktree/demo/task.json
node dist/cli.js build --root .playwright-worktree/demo/candidate --input main.js --input receipt.js --out-dir .playwright-worktree/demo/site --manifest .playwright-worktree/demo/build.json
node -e "const fs=require('node:fs'),p='.playwright-worktree/demo/original/receipt.js';fs.writeFileSync(p,fs.readFileSync(p,'utf8').replace('18','17'))"
```

Keep the site and manifest fixed. Launch Playwright with the example configuration. The first command should exit 2, the second 0.

```sh
node dist/cli.js run --dir .playwright-worktree/demo/site --manifest .playwright-worktree/demo/build.json --expect .playwright-worktree/demo/task.json --root .playwright-worktree/demo/original --require-local-inputs -- --config examples/checkout/playwright.config.ts
node dist/cli.js run --dir .playwright-worktree/demo/site --manifest .playwright-worktree/demo/build.json --expect .playwright-worktree/demo/task.json --root .playwright-worktree/demo/candidate --require-local-inputs -- --config examples/checkout/playwright.config.ts
```

| Copy          | Browser  | Build inputs | Local files before / after | Exit |
| ------------- | -------- | ------------ | -------------------------- | ---- |
| Original, 17  | verified | match        | mismatch / mismatch        | 2    |
| Candidate, 18 | verified | match        | match / match              | 0    |

When your runner creates copies, keep the label (original, candidate, retest) next to the returned `runId`. A digest or an exit code alone cannot identify the folder. The CLI keeps paths out of portable reports.

## Choose a boundary

- `--require-inputs` compares the build's recorded inputs with the task. This works on a runner without the source tree.
- `--require-local-inputs` adds a second requirement. The selected files on this machine must match the original task at both ends of `verify` or `run`. For a fresh build the first read doubles as Vite's pre-build sample. The final read follows all tests and retries. With `--url` or `--dir`, `--root` picks the checkout to inspect. It does not change the preview or Playwright's working directory.
- Add `--local-each-attempt` to sample around each non-skipped test as well. If the first attempt changes 18 to 17 and a retry restores 18, the outer reads both see 18. The two attempts can still report `unstable`. The guard preserves the browser result and Playwright's retry policy. The command applies the local requirement after the run.
- `--checkout` includes the real directory in the input fingerprint. Leave it off when comparing the same files across different worktrees. `--git` includes HEAD. Neither flag discovers unselected files.

The additional checks are opt-in. Each sample reads the selected files with at most four concurrent file buffers and runs Git only if requested. Per-attempt mode can be expensive in large parallel suites. A change that is fully reversed between samples can go unnoticed. Use immutable inputs if you need continuous stability.

## Check a running preview without Playwright

```sh
npx playwright-worktree verify --url http://127.0.0.1:4173 --manifest build.json --expect task.json --require-local-inputs --root ../review --json
```

The local check requires an independent task snapshot with input fingerprints. Only use a trusted task file. The default snapshot keeps a relative file list. For a portable snapshot repeat `--input` for each file and repeat `--git` or `--checkout` when used. Always repeat a non-secret `--revision` value. The manifest never chooses local paths. Match file bytes across machines, including line endings.

```ts
import { readExpectation, readManifest, verify } from 'playwright-worktree';

const expect = await readExpectation('task.json');
const report = await verify({
  url: 'http://127.0.0.1:4173',
  manifest: await readManifest('build.json'),
  expect,
  requireLocalInputs: true,
  root: '../review',
  inputs: { files: ['main.js', 'receipt.js'] },
});
console.log(report.preview, report.inputs, report.local, report.status);
if (report.status !== 'verified') process.exitCode = 2;
```

`preview` records the HTTP outcome before applying the local requirement. It is `not-run` when the input or manifest comparison blocked the request. `status` is the combined verdict. A missing or unreadable local file yields `unverified` if the preview otherwise passed.

| Local status | Interpretation                                                                              |
| ------------ | ------------------------------------------------------------------------------------------- |
| `match`      | Both samples matched the independent expectation.                                           |
| `mismatch`   | Both samples had the same unexpected fingerprint.                                           |
| `unstable`   | Two readable fingerprints differed, even if neither matched the task.                       |
| `unknown`    | The selection or settings differed (`scope`), or a sample could not be read (`unreadable`). |

### Wrap another check

```ts
import { readExpectation, withLocalInputs } from 'playwright-worktree';

const expect = await readExpectation('task.json');
const { result, local } = await withLocalInputs(
  { root: '../review', expect, inputs: { files: ['main.js', 'receipt.js'] } },
  async () => (await fetch('http://127.0.0.1:4173/health')).ok,
);
if (!result || local.status !== 'match') process.exitCode = 2;
```

The helper returns your result and the two readings. It propagates exceptions from the callback. It does not verify a build or change your process exit code.

## Check a saved result

```sh
npx playwright-worktree run --expect task.json --require-local-inputs --local-each-attempt -- --retries=1
npx playwright-worktree receipt --file .playwright-worktree/RUN_ID/receipt.json --expect task.json --require-local-inputs --local-each-attempt --json
```

Replace `RUN_ID` with the UUID printed by `run`. Without a local check, the CLI still writes schema 1. Local runs use schema 2 with `local` and `localAttempts` covered by the receipt digest. The latter is `null` for boundary-only checks or a count of each state across observed attempts. Missing attempt evidence is unknown. A failed requirement exits 2 even in warn mode. An existing Playwright test failure keeps its nonzero exit code.

`verifyReceipt(record, { expect, requireLocalInputs: true, localEachAttempt: true })` requires the recorded checks. A schema 1 receipt cannot satisfy a local requirement. Reading a receipt never reopens the original files. Keep the receipt digest independently if you need to recognize a particular result. Receipts are unsigned.

For per-attempt checks the runner stores the selection in a temporary private file for the worker fixtures and removes it during cleanup. Keep sensitive data out of file names and revision values. Upgrade the CLI, fixture and reporter together.
