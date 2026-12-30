import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import {
  snapshot,
  writeExpectation,
  fingerprintInputs,
  compareExpectation,
  verifyReceipt,
  buildWorktree,
  startPreview,
  verify,
} from 'playwright-worktree';
import { observeContext } from 'playwright-worktree/test';
import { temporary, cli, setupApp, exec, json, runFolder } from './helpers.mjs';

test('two actual Git worktrees on the same commit exercise different uncommitted changes', async (t) => {
  const temp = await temporary(t);
  const a = join(temp, 'red tree');
  const b = join(temp, 'blue tree');
  await mkdir(a);
  await setupApp(a);
  const git = (cwd, ...args) =>
    exec(
      'git',
      [
        '-c',
        'user.name=Local Test',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'commit.gpgSign=false',
        '-c',
        'core.hooksPath=' + join(temp, 'empty hooks'),
        '-c',
        'core.autocrlf=false',
        ...args,
      ],
      { cwd, windowsHide: true },
    );
  await git(a, 'init', '--quiet', '-b', 'main');
  await git(a, 'add', 'index.html', 'main.js', 'playwright.config.mjs', 'site.spec.mjs');
  await git(a, 'commit', '-q', '-m', 'Create local fixture');
  await git(a, 'worktree', 'add', '-q', '--detach', b, 'HEAD');
  assert.equal((await git(a, 'rev-parse', 'HEAD')).stdout, (await git(b, 'rev-parse', 'HEAD')).stdout);
  const checkouts = [a, b];
  for (const [i, dir] of checkouts.entries()) {
    for (const name of ['main.js', 'site.spec.mjs']) {
      const path = join(dir, name);
      await writeFile(path, (await readFile(path, 'utf8')).replace('Ready', i ? 'Blue' : 'Red'));
    }
  }
  const results = await Promise.all(checkouts.map((dir) => cli(dir, ['run'])));
  const reports = await Promise.all(
    results.map((result, i) => {
      assert.equal(result.code, 0, result.stderr + result.stdout);
      return json(join(runFolder(checkouts[i], result), 'browser.json'));
    }),
  );
  assert.ok(reports.every((r) => r.status === 'verified'));
  assert.notEqual(reports[0].buildId, reports[1].buildId);
  assert.notEqual(
    results[0].stdout.match(/on port (\d+)/)[1],
    results[1].stdout.match(/on port (\d+)/)[1],
  );
});

test('twenty parallel browser contexts with isolated previews and deliberately crossed references', async (t) => {
  const dir = await temporary(t);
  const app = join(dir, 'src');
  await mkdir(app);
  await setupApp(app);
  const sessions = [];
  // Build sequentially to bound the number of compiler processes on small CI machines.
  for (let i = 0; i < 20; i++) {
    await writeFile(
      join(app, 'main.js'),
      'document.querySelector("#result").textContent="Lane ' + i + '"',
    );
    const outDir = join(dir, 'build ' + i);
    const manifest = await buildWorktree({
      root: app,
      outDir,
      manifestPath: join(dir, 'ref ' + i + '.json'),
    });
    const preview = await startPreview({ dir: outDir, manifest });
    sessions.push({ manifest, url: preview.url });
    t.after(() => preview.close());
  }
  assert.equal(new Set(sessions.map((s) => s.url)).size, 20);
  assert.equal(new Set(sessions.map((s) => s.manifest.id)).size, 20);
  const browser = await chromium.launch();
  try {
    await Promise.all(
      sessions.map(async (session, i) => {
        const context = await browser.newContext();
        try {
          const wrong = sessions[(i + 1) % sessions.length].manifest;
          const swapped = await verify({ ...session, manifest: wrong });
          assert.equal(swapped.status, 'mismatch');
          const stop = observeContext(context, session);
          const page = await context.newPage();
          await page.goto(session.url);
          assert.equal(await page.locator('#result').textContent(), 'Lane ' + i);
          const report = await stop();
          assert.equal(report.status, 'verified', JSON.stringify(report));
          assert.equal(report.scripts, 1);
        } finally {
          await context.close();
        }
      }),
    );
  } finally {
    await browser.close();
  }
});

test('a task rejects both swapped build and manifest on clean HEAD twins with ignored generated modules', async (t) => {
  const base = await temporary(t);
  const a = join(base, 'A space'),
    b = join(base, 'B space');
  await mkdir(a);
  await setupApp(a);
  const git = async (cwd, ...args) =>
    (
      await exec(
        'git',
        [
          '-c',
          'user.name=Test',
          '-c',
          'user.email=test@example.invalid',
          '-c',
          'commit.gpgSign=false',
          '-c',
          'core.hooksPath=' + join(base, 'empty hooks'),
          '-c',
          'core.autocrlf=false',
          ...args,
        ],
        { cwd, windowsHide: true },
      )
    ).stdout.trim();
  await writeFile(join(a, '.gitignore'), 'generated.js\n.playwright-worktree/\nnode_modules/\n');
  await writeFile(
    join(a, 'main.js'),
    `import label from './generated.js'; document.querySelector('#result').textContent='Ready'; document.title=label;`,
  );
  await git(a, 'init', '--quiet', '-b', 'main');
  await git(a, 'add', '.');
  await git(a, 'commit', '-qm', 'same tree');
  await git(a, 'worktree', 'add', '-q', '--detach', b, 'HEAD');
  const file = 'generated.js';
  for (const [cwd, value] of [
    [a, 'A'],
    [b, 'B'],
  ]) {
    await writeFile(join(cwd, file), 'export default ' + JSON.stringify(value));
    assert.equal(await git(cwd, 'status', '--porcelain'), '');
  }
  const head = await git(a, 'rev-parse', 'HEAD');
  assert.equal(await git(b, 'rev-parse', 'HEAD'), head);
  const inputs = { files: ['main.js', file], git: true };
  const pin = await snapshot({ root: a, inputs, portable: true });
  const path = join(base, 'pin.json');
  await writeExpectation(path, pin);
  assert.doesNotMatch(JSON.stringify(pin), new RegExp(head + '|generated.js|main.js'));
  const outDir = join(base, 'dist'),
    manifestPath = join(base, 'manifest.json');
  const B = await buildWorktree({ root: b, outDir, manifestPath, inputs });
  assert.equal(compareExpectation(B, pin).inputs, 'mismatch');
  const served = await startPreview({ dir: outDir, manifest: B });
  try {
    const requested = await snapshot({ root: b, inputs, portable: true });
    const preview = { url: served.url, manifest: B, expect: requested, requireInputs: true };
    assert.equal((await verify(preview)).status, 'verified');
    const original = await verify({ ...preview, requireLocalInputs: true, root: a, inputs });
    const candidate = await verify({ ...preview, requireLocalInputs: true, root: b, inputs });
    assert.equal(original.preview, 'verified');
    assert.equal(original.local.status, 'mismatch');
    assert.equal(candidate.status, 'verified');
    assert.equal(candidate.local.status, 'match');
  } finally {
    await served.close();
  }
  const args = ['run', '--dir', outDir, '--manifest', manifestPath];
  const unpinned = await cli(a, args);
  assert.equal(unpinned.code, 0, unpinned.stdout + unpinned.stderr);
  assert.equal((await json(join(runFolder(a, unpinned), 'receipt.json'))).inputs, 'unknown');
  const pinned = await cli(a, [...args, '--expect', path, '--require-inputs']);
  assert.equal(pinned.code, 2, pinned.stdout + pinned.stderr);
  const receipt = await json(join(runFolder(a, pinned), 'receipt.json'));
  assert.equal(receipt.inputs, 'mismatch');
  assert.equal(receipt.attempts, 0);
  assert.equal(receipt.preflight, 'not-run');
  assert.equal(receipt.tests, 'not-run');
  const next = await cli(a, [
    'run',
    '--expect',
    path,
    '--input',
    file,
    '--input',
    'main.js',
    '--git',
    '--require-local-inputs',
    '--local-each-attempt',
  ]);
  assert.equal(next.code, 0, next.stdout + next.stderr);
  assert.ok(verifyReceipt(await json(join(runFolder(a, next), 'receipt.json')), { expect: pin }));
  const added = { files: ['main.js', 'new module.ts'], git: true };
  await writeFile(join(a, 'new module.ts'), 'one');
  const unstaged = await fingerprintInputs(added, a);
  await git(a, 'add', 'new module.ts');
  assert.deepEqual(await fingerprintInputs(added, a), unstaged);
  await writeFile(join(a, 'new module.ts'), 'two');
  assert.notDeepEqual(await fingerprintInputs(added, a), unstaged);
  await writeFile(join(a, 'new module.ts'), 'one');
  await git(a, 'commit', '-qm', 'new head');
  assert.notDeepEqual(await fingerprintInputs(added, a), unstaged);
});
