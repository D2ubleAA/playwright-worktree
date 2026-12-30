import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  snapshot,
  writeExpectation,
  verifyReceipt,
  validateReceipt,
  buildWorktree,
  startPreview,
} from 'playwright-worktree';
import { temporary, cli, setupApp, runFolder, json } from './helpers.mjs';

const generated = 'private-generated.txt';
const inputs = { files: [generated], revision: 'opaque-v42' };
const flags = ['--expect', 'task.json', '--revision', inputs.revision, '--require-local-inputs'];
async function app(t) {
  const root = await temporary(t);
  await setupApp(root);
  await writeFile(join(root, generated), '18');
  const expect = await snapshot({ root, inputs });
  await writeExpectation(join(root, 'task.json'), expect);
  return { root, expect };
}
const log = (r) => r.stdout + r.stderr;
const run = async (root, args, code) => {
  const r = await cli(root, ['run', ...args]);
  assert.equal(r.code, code, log(r));
  const folder = runFolder(root, r);
  const rec = validateReceipt(await json(join(folder, 'receipt.json')));
  const summary = await json(join(folder, 'summary.json'));
  assert.equal(rec.schema, 2);
  assert.equal(rec.exit, code);
  assert.deepEqual(rec.local, summary.local);
  assert.deepEqual(rec.localAttempts, summary.localAttempts);
  for (const name of [
    'receipt.json',
    'summary.json',
    ...(rec.attempts ? ['preflight.json', 'browser.json'] : []),
  ]) {
    assert.doesNotMatch(
      await readFile(join(folder, name), 'utf8'),
      /private-generated|test with spaces|opaque-v42|127\.0\.0\.1/,
    );
  }
  return { rec, r, folder };
};
const editTest = (root, code) =>
  writeFile(
    join(root, 'site.spec.mjs'),
    `
import {test,expect} from 'playwright-worktree/test'
import {readFile,writeFile} from 'node:fs/promises'
test('page',async({page},info)=>{
  await page.goto('./')
  await expect(page.locator('#result')).toHaveText('Ready')
  const change=n=>writeFile('private-generated.txt',String(n))
  ` +
      code +
      `
})`,
  );
test('run checks after Playwright finishes without changing the browser verdict', async (t) => {
  const { root, expect } = await app(t);
  await editTest(root, 'await change(17)');
  const { rec, r } = await run(root, flags, 2);
  assert.equal(rec.browser, 'verified');
  assert.equal(rec.tests, 'passed');
  assert.equal(rec.inputs, 'match');
  assert.deepEqual(rec.local, { before: 'match', after: 'mismatch', status: 'unstable' });
  assert.equal(rec.localAttempts, null);
  assert.equal(verifyReceipt(rec, { expect }), false);
  assert.match(r.stdout, /Local files unstable/);
});
test('failed tests retain their original code even when local inputs change', async (t) => {
  const { root } = await app(t);
  await editTest(root, "await change(17); throw Error('test failed')");
  const { rec } = await run(root, flags, 1);
  assert.equal(rec.local.status, 'unstable');
  assert.equal(rec.tests, 'failed');
});
test('a retry which restores the file cannot erase the earlier observations', async (t) => {
  const { root } = await app(t);
  await editTest(
    root,
    `if(!info.retry){await change(17);throw Error('retry')}
    expect(await readFile('private-generated.txt','utf8')).toBe('17')
    await change(18)`,
  );
  const args = ['--', '--retries=1'];
  const outer = await run(root, [...flags, ...args], 0);
  assert.equal(outer.rec.local.status, 'match');
  assert.equal(outer.rec.attempts, 2);
  assert.equal(verifyReceipt(outer.rec, { localEachAttempt: true }), false);
  const { rec, folder } = await run(
    root,
    [...flags, '--mode', 'warn', '--local-each-attempt', ...args],
    2,
  );
  assert.equal(rec.browser, 'verified');
  assert.equal(rec.tests, 'passed');
  assert.equal(rec.local.status, 'match');
  assert.deepEqual(rec.localAttempts, { match: 0, unstable: 2, mismatch: 0, unknown: 0 });
  assert.deepEqual((await json(join(folder, 'browser.json'))).localAttempts, rec.localAttempts);
});
test('v2 receipt with repeated attempts verifies away from the original checkout', async (t) => {
  const { root, expect } = await app(t);
  const { rec, folder } = await run(
    root,
    [...flags, '--local-each-attempt', '--', '--repeat-each=2', '--workers=2'],
    0,
  );
  assert.equal(rec.localAttempts.match, 2);
  assert.ok(verifyReceipt(rec, { expect, requireLocalInputs: true, localEachAttempt: true }));
  await writeFile(join(root, generated), 'gone');
  const result = await cli(folder, [
    'receipt',
    '--file',
    'receipt.json',
    '--expect',
    join(root, 'task.json'),
    '--local-each-attempt',
    '--json',
  ]);
  assert.equal(result.code, 0, log(result));
  assert.ok(JSON.parse(result.stdout).ok);
});
test('both a directory and an HTTP preview can be checked against a different local folder', async (t) => {
  const { root } = await app(t);
  const dir = join(root, 'dist');
  const manifest = await buildWorktree({
    root,
    inputs,
    outDir: dir,
    manifestPath: join(root, 'built.json'),
  });
  const preview = await startPreview({ dir, manifest });
  t.after(() => preview.close());
  const other = join(root, 'review copy');
  await mkdir(other);
  await writeFile(join(other, generated), '17');
  for (const args of [
    ['--dir', 'dist'],
    ['--url', preview.url],
  ]) {
    const { rec } = await run(
      root,
      [...flags, ...args, '--root', other, '--manifest', 'built.json', '--mode', 'warn'],
      2,
    );
    assert.equal(rec.inputs, 'match');
    assert.equal(rec.local.status, 'mismatch');
    assert.equal(rec.browser, 'verified');
  }
  await writeFile(join(other, generated), '18');
  const { rec } = await run(
    root,
    [...flags, '--dir', 'dist', '--manifest', 'built.json', '--root', other],
    0,
  );
  assert.equal(rec.local.status, 'match');
  assert.ok(verifyReceipt(rec, { requireLocalInputs: true }));
});
test('an early build comparison failure remains explicit and portable pins require a selection', async (t) => {
  const { root } = await app(t);
  const portable = await snapshot({ root, inputs, portable: true });
  await writeExpectation(join(root, 'portable.json'), portable);
  for (const args of [
    ['--require-local-inputs'],
    ['--local-each-attempt'],
    ['--require-local-inputs', '--expect', 'portable.json'],
  ]) {
    assert.equal((await cli(root, ['run', ...args])).code, 2);
  }
  await writeFile(join(root, generated), '17');
  const { rec } = await run(root, [...flags, '--local-each-attempt', '--mode', 'warn'], 2);
  assert.equal(rec.browser, 'not-run');
  assert.equal(rec.attempts, 0);
  assert.equal(rec.inputs, 'mismatch');
  assert.equal(rec.local.status, 'mismatch');
});

test('missing fixture evidence cannot pass required attempt checks in warn mode', async (t) => {
  const { root } = await app(t);
  await writeFile(
    join(root, 'site.spec.mjs'),
    "import {test} from '@playwright/test'; test('unguarded',async({page})=>{await page.goto('./')})",
  );
  const { rec } = await run(root, [...flags, '--mode', 'warn', '--local-each-attempt'], 2);
  assert.equal(rec.local.status, 'match');
  assert.equal(rec.localAttempts.unknown, 1);
  assert.equal(rec.browser, 'unverified');
  assert.equal(verifyReceipt(rec), false);
});
