# Task snapshots and receipts

A test runner can receive build B and the correct manifest for B when a task actually requested A. The browser check alone will verify B. Keep a second reference with whoever requested A.

Try `npx playwright-worktree demo --inputs` with only Node.js installed. For a live browser example, complete the [Playwright setup](../README.md#quick-start) first.

[Local files and retries](LOCAL.md) covers the optional `--require-local-inputs` check in 0.4.0. It produces a schema 2 receipt. Commands without the new option keep their schema 1 format.

## Choosing inputs

Run code generation first. From the Vite root, select the files that matter for this test. Paths use forward slashes and are relative to the selected root. A snapshot file is created exclusively. Use a fresh path for each task.

```sh
npx playwright-worktree snapshot --input src/main.ts --input src/generated.ts --output .playwright-worktree/job-a.json
npx playwright-worktree run --expect .playwright-worktree/job-a.json --require-inputs
```

The local snapshot contains a random task UUID, the combined input fingerprint and a private recipe with the relative file names and selection flags. This lets a fresh run repeat the selection. Only use snapshots from a trusted source. Store them outside the preview, away from public directories and build outputs.

- **Files.** Each `--input` is a regular file. Staged, unstaged, untracked and ignored files work the same way. The reader uses working-tree bytes, removes duplicate names and sorts paths. Line endings and case matter. Use exact paths. There is no glob expansion or automatic discovery.
- **Generated code.** Include a generated module explicitly after its producer finishes. An edit outside the list has no effect. If a plugin generates data only in memory, have its owner supply a non-secret revision or rely on the independently retained output reference.
- **Private configuration.** Keep credentials out of the list. The reader rejects traversal, symbolic links within the root, hard links and common sensitive names including `.env*`, `.npmrc` and key files. These checks cannot identify arbitrary secrets. Use `--revision config-42` to include an externally managed configuration revision and pass the same revision when building. Avoid sensitive values on command lines.
- **Git.** Add `--git` to include HEAD alongside the files. A clean HEAD alone cannot identify uncommitted changes. `--checkout` includes the local resolved root in the digest. Use it when testing a specific directory on one machine. Omit it for builds in another checkout. Git is only invoked for `--git`.
- **Portable pins.** Add `--portable` to omit the private recipe. When building, supply the same `--input` paths and flags again. Comparing a prebuilt manifest requires neither the files nor a Git checkout. Hashes can be identifying, so limit access to the snapshot even in portable form.

A fresh run samples inputs before and after the managed build. The Vite plugin samples at config resolution and when the output bundle is written. A persistent change or failed second read marks the inputs unstable. A missing file on the initial read fails setup. Two samples can miss a change that is later reversed. For reproducible builds, freeze inputs for the duration of the build. Vite configuration, dependencies, the environment, network services and virtual modules may affect output independently of the files you select.

## Build once and verify elsewhere

The requesting task saves `task.json` separately, then the builder records its own observation. For a project where the entry is `src/main.ts`, the following commands demonstrate both stages.

```sh
npx playwright-worktree snapshot --input src/main.ts --portable --output task.json
npx playwright-worktree build --input src/main.ts --out-dir site --manifest build.json
npx playwright-worktree run --dir site --manifest build.json --expect task.json --require-inputs
```

For an existing Vite pipeline, use this plugin configuration in the trusted builder.

```ts
import { defineConfig } from 'vite';
import { worktreePlugin } from 'playwright-worktree/vite';

export default defineConfig({
  plugins: [worktreePlugin({ manifestPath: 'build.json', inputs: { files: ['src/main.ts'] } })],
});
```

A managed CLI build supplies its own plugin. Pass input options to the CLI in that case. Use the final URL for a remote preview.

```sh
npx playwright-worktree verify --url https://preview.example.com/ --manifest build.json --expect task.json --require-inputs --json
```

### Pin an exact artifact

If a trusted build already exists, snapshot its manifest **before** transferring the build. Retain the snapshot with the requesting job. Two independent builds of the same files have different build IDs, so use this with the existing artifact.

```sh
npx playwright-worktree snapshot --manifest build.json --output artifact-pin.json
npx playwright-worktree run --dir site --manifest build.json --expect artifact-pin.json
```

This pins the build ID, base path, ordered asset paths and checksums, and any recorded input evidence. File order matters because diagnostics use indexes. Whitespace in JSON has no effect. A manifest-only pin leaves input identity unknown. To check both, provide the trusted manifest and an independent file selection when creating the snapshot. Making a pin from the returned bundle in the receiving job only checks self-consistency.

## Codex and Claude Code

Keep one task UUID per request and a separate output directory per run. A queue can pass a UUID with `--task-id` or use the one returned by `snapshot`. Knowing a workspace, conversation or job ID helps route messages. Only independent evidence can establish which build was requested.

**Codex worktrees.** Have the requesting task create a snapshot in its intended worktree after generation. Keep the snapshot outside the artifact handoff. Give the worker access to a read-only copy and use `run --expect … --require-inputs`. A worker can report back the receipt and run UUID. Compare them with the retained task record.

**Claude Code sessions.** From a monorepo root, select files relative to the Vite app. Pass the Playwright configuration relative to the shell working directory. Use a different output file for every session.

```sh
npx playwright-worktree snapshot --root apps/store --input src/main.ts --input src/catalog.ts --output evidence/session-42.json
npx playwright-worktree run --root apps/store --expect evidence/session-42.json --require-inputs --report-dir evidence/runs -- --config apps/store/playwright.config.ts
```

Both recipes use ordinary CLI calls. No agent SDK or network integration is required. A bridge should record message delivery separately from test, build and input status. If it only receives a finished report, keep the source expectation unknown.

## GitHub Actions

Start with the [two-job workflow](WORKFLOWS.md#github-actions). For stronger separation, the trusted job can retain a portable snapshot as a job output while uploading the site and build manifest as before. Use the actual files from your application.

```yaml
# On the build job, alongside runs-on and steps
outputs:
  task: ${{ steps.pin.outputs.task }}
# Include the next two steps after checkout, npm ci and any code generation
steps:
  - id: pin
    run: |
      npx playwright-worktree snapshot --input src/main.ts --portable --output task.json
      node -e "console.log('task=' + JSON.stringify(require('./task.json')))" >> "$GITHUB_OUTPUT"
  - run: npx playwright-worktree build --input src/main.ts --out-dir site --manifest expected.json
```

In the test job, after downloading the artifacts, replace the run step. This passes JSON as data through an environment variable. The previous job's step output is independent of the downloaded files. Keep the jobs and build configuration trusted.

```yaml
- name: Compare the requested inputs
  env:
    EXPECTED_TASK: ${{ needs.build.outputs.task }}
  run: |
    printf '%s' "$EXPECTED_TASK" > requested.json
    npx playwright-worktree run --dir site --manifest expected.json --expect requested.json --require-inputs --report-dir evidence -- --project=chromium
```

## What a receipt proves

The CLI prints a run UUID. Read `.playwright-worktree/<run-id>/receipt.json` or the corresponding folder under `--report-dir`. Receipts omit full URLs, checkout paths, test names, source files, raw configuration revisions and Git diffs. The manifest contains relative asset names. Restrict access to detailed Playwright reports, logs and traces separately.

| Field                            | Interpretation                                                                                                                                                                                            |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests`                          | Playwright's final status before the guard reporter applies its final override. Includes fixture errors. `not-run` means the runner was never started and `unknown` means a final report was unavailable. |
| `preflight`, `browser`, `build`  | HTTP and browser observations, then the combined verdict. Both stages must verify. A mismatch takes priority over incomplete coverage.                                                                    |
| `reference`                      | Whether an independently pinned manifest matches. `unknown` when no exact artifact pin was supplied.                                                                                                      |
| `inputs`                         | `match` for matching selected inputs, `mismatch` for changed contents, `unknown` for missing or incomparable selections and `unstable` for changes seen across the build.                                 |
| `attempts`                       | Number of executed test attempts, including retries. Skips are reported separately in `browser.json`.                                                                                                     |
| `taskId`, `runId`, `buildId`     | Request, execution and artifact identities. A run without an explicit task or snapshot uses its run UUID as its task UUID.                                                                                |
| Digests                          | The expectation, manifest, reporter summary and receipt have separate SHA-256 digests. A missing stage has a null digest.                                                                                 |
| `mode`, `inputsRequired`, `exit` | Enforcement policy and final process result. A warning can leave the exit code at zero even if the build or input evidence failed.                                                                        |

The browser attachment is tied to the run, task, expected pin, build, observed manifest digest, test ID, project, repeat index, retry and shard. The reporter checks those values against its session and Playwright's own result. It rejects missing, duplicate, malformed and misrouted evidence. It sorts fixed-size attempt digests before summarizing the run. Parallel completion order has no effect on that reduction.

```js
import { readFile } from 'node:fs/promises';
import { readExpectation, validateReceipt, verifyReceipt } from 'playwright-worktree';

const [taskFile, receiptFile] = process.argv.slice(2);
const expect = await readExpectation(taskFile);
const record = validateReceipt(JSON.parse(await readFile(receiptFile, 'utf8')));
const ok = verifyReceipt(record, { expect, requireInputs: true });
console.log({ ok, tests: record.tests, build: record.build, inputs: record.inputs });
if (!ok) process.exitCode = 1;
```

`validateReceipt` checks the schema and the embedded digest. `verifyReceipt` also requires successful tests, a verified build, a zero exit code and agreement with supplied expectations. Supply the original `runId`, `receiptDigest` or `reportDigest` when you need to distinguish multiple runs of one task. Receipts are unsigned. Anyone able to change a report can recompute its digest. Use trusted storage or your CI platform's artifact attestations if you need authenticated provenance.

## Upgrade from 0.2.0

Upgrade the CLI, fixture and reporter together with `npm install -D playwright-worktree@^0.4.0`. Existing schema 1 manifests and unpinned runs still work. An older build lacks input evidence, so it cannot satisfy `--require-inputs`. Start by collecting a snapshot, then enable input enforcement. Existing generic `demo` output keeps its five checks. Add `--inputs` for the two task controls.

Strict mode blocks mismatched expectations, missing requested evidence and unstable inputs. In warn mode inspect the receipt even when tests pass. `--require-inputs` always blocks an input state other than `match`. Initial configuration and read errors still fail in both modes. Keep the previous workflow when a job has no independent reference. The receipt will report the limits of what could be verified.
