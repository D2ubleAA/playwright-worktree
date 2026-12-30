# Changelog

## 0.3.0 — 2026-12-30

- Pin generated or tracked files after code generation with `snapshot`. Compare a separately retained input or manifest expectation during `run` and `verify`.
- Record input changes around CLI and plugin builds. Opt in to Git HEAD, local checkout identity or a configuration revision.
- Bind every browser attachment to its task, run, manifest and retry. Reject mixed evidence across projects, repetitions and shards.
- Emit a compact, versioned `receipt.json`. Check it with the standalone `receipt` command or `verifyReceipt` in JavaScript and TypeScript.
- Reproduce a swapped build and manifest with `demo --inputs`. See the [migration and task guide](docs/TASKS.md) for guarantees and limitations.
- Keep existing schema 1 manifests and optional peer integrations. Stream asset hashing and bound input reads to four concurrent files.

## 0.2.0 — 2026-12-29

- Add opt-in stylesheet verification to the API, CLI and browser fixture. Exercise Node 26 in CI.
- Adopt ISC for this release and standardize the README badges.

## 0.1.0

First public release.

- Zero runtime dependencies. Standalone HTTP demo, static configuration review and preview verification require only Node.js.
- Isolated Vite builds and loopback previews, with a separate reference manifest.
- Static Playwright configuration review and runnable checkout demo.
- HTTP preflight, Playwright response checks and per-test JSON attachments.
- Strict and warning modes, existing CI artifacts and remote previews.
- Typed APIs, automatic Playwright fixture, Vite plugin and portable checkout example.
- Windows and Linux test workflows, including clean tarball installation.
