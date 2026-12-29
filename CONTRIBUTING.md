# Development and release

Use Node.js 22.12 or newer, npm and Git. Run these commands from the source checkout.

```sh
npm ci
npx playwright install --with-deps --only-shell chromium
npm test
npm run test:worktrees
npm run test:pack
```

`npm test` rebuilds the package with TypeScript and runs the unit and integration suites. Worktree tests create a throwaway Git repository with two working directories and test twenty simultaneous preview servers with Chromium. The package test packs the current `dist` directory, installs the resulting tarball into a clean temporary project, and checks runtime and TypeScript behavior in CommonJS and ESM consumers. Run the build first after source changes. The package test needs access to npm or a populated npm cache.

## Development commands

| Task                                              | Command                 |
| ------------------------------------------------- | ----------------------- |
| Compile declarations and CLI                      | `npm run build`         |
| Check types                                       | `npm run check`         |
| Format files                                      | `npm run format`        |
| Run a local Chromium demo                         | `npm run demo`          |
| Compare observed and plain checkout timings       | `npm run benchmark`     |
| Run the full release rehearsal without publishing | `npm run release:check` |

The benchmark alternates observed and unobserved visits, discards the first pair and reports median times over twelve pairs. It excludes compilation, browser startup and creation of a fresh context. It describes only the included checkout example.

### Linux container

```sh
docker build -f Dockerfile.test -t playwright-worktree-check:local .
docker run --rm --shm-size=1g playwright-worktree-check:local
```

The container runs the release rehearsal. No npm credentials are copied into the test image.

## Release checklist

1. Review the version, changelog, license, author, optional peer ranges and package metadata. Keep the standalone commands dependency-free. The tarball test checks the installation tree.
2. Run `npm audit` and `npm run release:check`. The latter ends with a dry run. Inspect the npm file list and package size.
3. Create the distributable with `npm pack`. Inspect the tarball before publishing. The npm package includes compiled JavaScript, declarations, documentation and the checkout example.
4. For an authorized release from an authenticated npm account with publishing rights, run `npm publish ./playwright-worktree-0.2.0.tgz --access public` for this version. Replace the filename for future versions. This is the live publication step.
5. Verify the published version using `npm view playwright-worktree version` and test the public package in an empty directory.

The repository does not publish on push or on a tag. Do not commit credentials, local output, manifests or test reports.
