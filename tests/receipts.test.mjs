import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from 'vite';
import {
  buildWorktree,
  readManifest,
  compareExpectation,
  readExpectation,
  snapshot,
  writeExpectation,
  verifyReceipt,
  validateReceipt,
  startPreview,
  manifestDigest,
} from 'playwright-worktree';
import { worktreePlugin } from 'playwright-worktree/vite';
import { temporary, cli, setupApp, runFolder, json } from './helpers.mjs';

const log = (r) => r.stdout + r.stderr;
const report = async (cwd, r) => validateReceipt(await json(join(runFolder(cwd, r), 'receipt.json')));
const inputs = { files: ['main.js', 'index.html'] };
const buildAt = (dir, name, files = inputs) =>
  buildWorktree({
    root: dir,
    outDir: join(dir, name),
    manifestPath: join(dir, name + '.json'),
    inputs: files,
  });
const flags = ['run', '--dir', 'dist', '--manifest', 'dist.json'];
async function app(t) {
  const dir = await temporary(t);
  await setupApp(dir);
  return dir;
}
test('fresh run replays the pin recipe and verifies the receipt through both APIs', async (t) => {
  const dir = await app(t);
  const saved = await cli(dir, [
    'snapshot',
    '--output',
    'private.json',
    '--input',
    'index.html',
    '--input',
    'main.js',
    '--checkout',
    '--revision',
    'config-SECRET',
  ]);
  assert.equal(saved.code, 0, log(saved));
  const expect = await readExpectation(join(dir, 'private.json'));
  const r = await cli(dir, [
    'run',
    '--expect',
    'private.json',
    '--require-inputs',
    '--revision',
    'config-SECRET',
  ]);
  assert.equal(r.code, 0, log(r));
  const rec = await report(dir, r);
  assert.equal(rec.taskId, expect.taskId);
  assert.equal(rec.inputs, 'match');
  assert.equal(rec.reference, 'unknown');
  assert.equal(rec.attempts, 1);
  assert.ok(verifyReceipt(rec, { expect, requireInputs: true }));
  assert.equal(verifyReceipt(rec, { expect: await snapshot({ root: dir, inputs }) }), false);
  for (const file of ['receipt.json', 'browser.json', 'summary.json', 'preflight.json']) {
    assert.doesNotMatch(
      await readFile(join(runFolder(dir, r), file), 'utf8'),
      /config-SECRET|main\.js|index\.html|test with spaces|127\.0\.0\.1|application/,
    );
  }
  const args = [
    'receipt',
    '--file',
    join(runFolder(dir, r), 'receipt.json'),
    '--expect',
    'private.json',
    '--require-inputs',
    '--json',
  ];
  const valid = await cli(dir, [...args, '--digest', rec.receiptDigest]);
  assert.equal(valid.code, 0, log(valid));
  assert.ok(JSON.parse(valid.stdout).ok);
  assert.equal((await cli(dir, [...args, '--digest', 'c'.repeat(64)])).code, 2);
  const other = await cli(dir, ['run', '--expect', 'private.json', '--revision', 'other']);
  assert.equal(other.code, 2, log(other));
  assert.equal((await report(dir, other)).inputs, 'mismatch');
});
test('a pinned prebuilt manifest and inputs work locally and against a separate preview', async (t) => {
  const dir = await app(t);
  const r = await cli(dir, [
    'build',
    '--out-dir',
    'dist',
    '--manifest',
    'dist.json',
    '--input',
    'main.js',
    '--input',
    'index.html',
  ]);
  assert.equal(r.code, 0, log(r));
  const manifest = await readManifest(join(dir, 'dist.json'));
  const expect = await snapshot({ manifest, root: dir, inputs, portable: true });
  await writeExpectation(join(dir, 'expected'), expect);
  const preview = await startPreview({ dir: join(dir, 'dist'), manifest });
  t.after(() => preview.close());
  for (const args of [flags, ['run', '--url', preview.url, '--manifest', 'dist.json']]) {
    const run = await cli(dir, [...args, '--expect', 'expected', '--require-inputs']);
    assert.equal(run.code, 0, log(run));
    const rec = await report(dir, run);
    assert.equal(rec.reference, 'match');
    assert.equal(rec.inputs, 'match');
    assert.ok(verifyReceipt(rec, { expect, manifestDigest: manifestDigest(manifest) }));
  }
  const result = await cli(dir, [
    'verify',
    '--url',
    preview.url,
    '--manifest',
    'dist.json',
    '--expect',
    'expected',
    '--require-inputs',
    '--json',
  ]);
  assert.equal(result.code, 0, log(result));
  assert.equal(JSON.parse(result.stdout).reference, 'match');
  assert.doesNotMatch(JSON.stringify(manifest.inputs), /main|index/);
});
test('a manifest-only pin blocks a matched pair from the wrong build, before any connection', async (t) => {
  const dir = await app(t);
  const original = await buildAt(dir, 'original');
  const pin = await cli(dir, ['snapshot', '--manifest', 'original.json', '--output', 'trusted']);
  assert.equal(pin.code, 0, log(pin));
  const next = await buildAt(dir, 'dist');
  assert.notEqual(next.id, original.id);
  const r = await cli(dir, [
    'run',
    '--url',
    'http://127.0.0.1:1',
    '--manifest',
    'dist.json',
    '--expect',
    'trusted',
  ]);
  assert.equal(r.code, 2);
  assert.match(log(r), /REFERENCE_MISMATCH/);
  const rec = await report(dir, r);
  assert.equal(rec.reference, 'mismatch');
  assert.equal(rec.preflight, 'not-run');
  assert.equal(rec.browser, 'not-run');
  assert.equal(rec.tests, 'not-run');
  assert.equal(rec.inputs, 'unknown');
  assert.ok(!verifyReceipt(rec));
});
test('legacy manifests stay compatible. Requiring input identity fails closed, even in warn mode', async (t) => {
  const dir = await app(t);
  const m = await buildWorktree({
    root: dir,
    outDir: join(dir, 'dist'),
    manifestPath: join(dir, 'dist.json'),
  });
  assert.equal(m.inputs, undefined);
  const normal = await cli(dir, flags);
  assert.equal(normal.code, 0, log(normal));
  const ordinary = await report(dir, normal);
  assert.equal(ordinary.inputs, 'unknown');
  assert.ok(verifyReceipt(ordinary));
  assert.ok(!verifyReceipt(ordinary, { requireInputs: true }));
  const required = await cli(dir, [...flags, '--mode', 'warn', '--require-inputs']);
  assert.equal(required.code, 2, log(required));
  assert.equal((await report(dir, required)).attempts, 0);
  assert.match(log(required), /INPUTS_UNKNOWN/);
});
test('warn keeps passing tests separate from mismatched source inputs and a passed browser check', async (t) => {
  const dir = await app(t);
  const pin = await snapshot({ root: dir, inputs });
  await writeExpectation(join(dir, 'pin'), pin);
  await writeFile(join(dir, 'main.js'), 'document.querySelector("#result").textContent="Ready"; // new');
  await buildAt(dir, 'dist');
  const r = await cli(dir, [...flags, '--expect', 'pin', '--mode', 'warn']);
  assert.equal(r.code, 0, log(r));
  const rec = await report(dir, r);
  assert.equal(rec.inputs, 'mismatch');
  assert.equal(rec.tests, 'passed');
  assert.equal(rec.build, 'verified');
  assert.ok(!verifyReceipt(rec));
});
test('Vite plugin and managed build sample both sides of the build, including mutations', async (t) => {
  const dir = await app(t);
  const reference = await snapshot({ inputs, root: dir });
  const plugin = () => worktreePlugin({ inputs, manifestPath: 'expected' });
  await build({ root: dir, plugins: [plugin()], logLevel: 'error' });
  const stable = await readManifest(join(dir, 'expected'));
  assert.equal(compareExpectation(stable, reference).inputs, 'match');
  await build({
    root: dir,
    plugins: [
      plugin(),
      { name: 'generate', buildStart: () => writeFile(join(dir, 'main.js'), 'console.log(1)') },
    ],
    logLevel: 'error',
  });
  const moving = await readManifest(join(dir, 'expected'));
  assert.deepEqual(moving.inputs, { unstable: true });
  await writeFile(
    join(dir, 'vite.config.mjs'),
    `import {writeFileSync} from 'node:fs';
 export default {plugins:[{name:'generate',buildStart(){writeFileSync(` +
      JSON.stringify(join(dir, 'main.js')) +
      `,'console.log(2)')}}]}`,
  );
  const managed = await buildAt(dir, 'unstable');
  assert.deepEqual(managed.inputs, { unstable: true });
  const r = await cli(dir, ['run', '--dir', 'unstable', '--manifest', 'unstable.json']);
  assert.equal(r.code, 2, log(r));
  assert.equal((await report(dir, r)).inputs, 'unstable');
});
test('a retry keeps each attachment bound to its own test, project, shard and repeat', async (t) => {
  const dir = await app(t);
  await writeFile(
    join(dir, 'playwright.config.mjs'),
    `import {withWorktree} from 'playwright-worktree';
 export default withWorktree({ workers:2, reporter:[['json']],projects:[{name:'west'},{name:'east'}] });`,
  );
  await writeFile(
    join(dir, 'site.spec.mjs'),
    `import {test} from 'playwright-worktree/test';
 test('example',async({page},info)=>{await page.goto('./');if(!info.retry)throw Error('force retry')});`,
  );
  const ids = new Set();
  for (const shard of ['1/2', '2/2']) {
    const r = await cli(dir, ['run', '--', '--retries=1', '--repeat-each=2', '--shard=' + shard]);
    assert.equal(r.code, 0, log(r));
    const folder = runFolder(dir, r);
    const summary = await report(dir, r);
    const suites = (await json(join(folder, 'report.json'))).suites;
    let attempts = 0;
    for (const suite of suites)
      for (const spec of suite.specs)
        for (const tc of spec.tests)
          for (const result of tc.results) {
            const attachment = result.attachments.find((a) => a.name === 'playwright-worktree.json');
            const ev = JSON.parse(Buffer.from(attachment.body, 'base64'));
            assert.equal(ev.retry, result.retry);
            assert.equal(ev.runId, summary.runId);
            assert.equal(ev.manifestDigest, summary.manifestDigest);
            assert.equal(ev.taskId, summary.taskId);
            assert.ok(!ids.has(ev.attemptId));
            ids.add(ev.attemptId);
            attempts++;
          }
    assert.equal(summary.attempts, attempts);
    assert.ok(verifyReceipt(summary));
  }
  assert.equal(ids.size, 8);
});
test('a missing reporter and a failing application each produce a non-passing receipt', async (t) => {
  const dir = await app(t);
  await writeFile(
    join(dir, 'site.spec.mjs'),
    `import {test} from 'playwright-worktree/test';
 test('app',async({page})=>{await page.goto('./');throw Error('regression')});`,
  );
  const failure = await cli(dir, ['run']);
  const rec = await report(dir, failure);
  assert.equal(rec.tests, 'failed');
  assert.equal(rec.build, 'verified');
  assert.equal(rec.exit, 1);
  assert.ok(!verifyReceipt(rec));
  await writeFile(join(dir, 'playwright.config.mjs'), "export default {reporter:'line'}");
  const broken = await cli(dir, ['run']);
  const incomplete = await report(dir, broken);
  assert.equal(incomplete.tests, 'unknown');
  assert.equal(incomplete.build, 'unverified');
  assert.equal(incomplete.exit, 2);
  assert.ok(!verifyReceipt(incomplete));
});
