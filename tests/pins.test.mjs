import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile, mkdir, link, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  manifestDigest,
  fingerprintInputs,
  compareInputs,
  compareExpectation,
  validateManifest,
  snapshot,
  validateExpectation,
  expectationDigest,
  writeExpectation,
  readExpectation,
  verify,
  validateReceipt,
  verifyReceipt,
} from 'playwright-worktree';
import { cli, fixture, temporary, json } from './helpers.mjs';
import { receipt } from '../dist/receipt.js';
import { attemptId } from '../dist/config.js';
import Reporter, { checkReport } from '../dist/reporter.js';

test('a portable pin compares raw bytes independent of timestamps, duplicates and input order', async (t) => {
  const root = await temporary(t);
  const names = ['src/espacio ü.ts', 'src/第二.js', 'empty'];
  await mkdir(join(root, 'src'));
  const bytes = Buffer.alloc(1024 * 1024 + 1, 254);
  await Promise.all(
    names.map((name, i) => writeFile(join(root, name), i === 0 ? bytes : i === 1 ? 'abc' : '')),
  );
  const options = { files: names, revision: 'private-config-REV' };
  const a = await fingerprintInputs(options, root);
  const pin = await snapshot({ root, inputs: options, portable: true });
  assert.equal(compareInputs(pin.inputs, a), 'match');
  assert.doesNotMatch(JSON.stringify(pin), /espacio|第二|empty|REV|src/);
  assert.deepEqual(
    a,
    await fingerprintInputs({ ...options, files: [...names].reverse().concat(names) }, root),
  );
  assert.equal(
    compareInputs(a, await fingerprintInputs({ ...options, revision: 'other' }, root)),
    'mismatch',
  );
  assert.equal(compareInputs(a, await fingerprintInputs({ files: names }, root)), 'unknown');
  assert.equal(compareInputs(a, await fingerprintInputs({ files: names.slice(1) }, root)), 'unknown');
  bytes[bytes.length - 1] = 0;
  await writeFile(join(root, names[0]), bytes);
  assert.equal(compareInputs(a, await fingerprintInputs(options, root)), 'mismatch');
  assert.equal(compareInputs(undefined, a), 'unknown');
  assert.equal(compareInputs(a, undefined), 'unknown');
  assert.equal(compareInputs(a, { unstable: true }), 'unstable');
});
test('checkout identity is optional, files can match across roots', async (t) => {
  const a = await temporary(t),
    b = await temporary(t);
  for (const dir of [a, b]) await writeFile(join(dir, 'app.js'), 'same');
  for (const checkout of [false, true]) {
    const o = { files: ['app.js'], checkout };
    assert.equal(
      compareInputs(await fingerprintInputs(o, a), await fingerprintInputs(o, b)),
      checkout ? 'mismatch' : 'match',
    );
  }
});
test('private snapshots use exclusive creation and validated, normalized paths', async (t) => {
  const root = await temporary(t);
  const file = join(root, 'pin.json');
  await writeFile(join(root, 'a'), 'content');
  const pin = await snapshot({ root, inputs: { files: ['a', 'a'], revision: 'no-raw-value' } });
  assert.deepEqual(pin.selection.files, ['a']);
  assert.doesNotMatch(JSON.stringify(pin), /no-raw-value|content|test with spaces/);
  await writeExpectation(file, pin);
  assert.deepEqual(await readExpectation(file), pin);
  await assert.rejects(writeExpectation(file, { ...pin, taskId: randomUUID() }), /new private/);
  assert.deepEqual(await json(file), pin);
  const noRecipe = { ...pin };
  delete noRecipe.selection;
  assert.equal(expectationDigest(pin), expectationDigest(noRecipe));
  for (const issue of [
    null,
    {},
    [],
    { ...pin, inputs: undefined },
    { ...pin, kind: 'receipt' },
    { ...pin, schema: 2 },
    { ...pin, taskId: 'bad' },
    { ...pin, inputs: { scope: 'a', digest: 'b' } },
    { ...pin, selection: { ...pin.selection, files: ['../x'] } },
  ])
    assert.throws(() => validateExpectation(issue));
  await writeFile(file, '{}');
  await assert.rejects(readExpectation(file), /snapshot/);
});
test('deny directory traversal, credential files, links and invalid inputs without printing names', async (t) => {
  const root = await temporary(t);
  for (const files of [
    [],
    ['.'],
    ['..'],
    ['a//b'],
    ['F:/x'],
    ['/usr/bin/a'],
    ['a/../b'],
    ['a\\b'],
    ['x:ads'],
    ['a/.env.production'],
    ['.ENV'],
    ['.env.local'],
    ['.git/config'],
    ['.ssh/config'],
    ['.npmrc'],
    ['test.key'],
    ['client.pem'],
    ['private\\name'],
    ['a/'],
    [null],
    ['unknown-private-name'],
  ]) {
    await assert.rejects(
      fingerprintInputs({ files }, root),
      (e) => !String(e).includes(root) && !String(e).includes('unknown-private-name'),
    );
  }
  await mkdir(join(root, 'dir'));
  await writeFile(join(root, 'dir', 'source'), 'x');
  await link(join(root, 'dir', 'source'), join(root, 'clone'));
  await symlink(join(root, 'dir'), join(root, 'via'), process.platform === 'win32' ? 'junction' : 'dir');
  await writeFile(join(root, 'dir', 'second'), 'x');
  for (const file of ['dir', 'clone', 'via/second'])
    await assert.rejects(fingerprintInputs({ files: [file] }, root));
  await assert.rejects(fingerprintInputs({ files: ['dir/second'], revision: ' ' }, root), /revision/);
});
test('manifest pins include the marker, base, paths, ordered file hashes and input state', async (t) => {
  const { manifest, dir } = await fixture(t);
  const pin = await snapshot({ manifest });
  assert.equal(compareExpectation(manifest, pin).reference, 'match');
  assert.equal(compareExpectation(manifest, pin).inputs, 'unknown');
  assert.equal(manifestDigest(JSON.parse(JSON.stringify(manifest, null, 4))), pin.manifestDigest);
  const inputs = await fingerprintInputs({ files: ['entry.js'] }, dir);
  const first = manifest.files[0];
  for (const m of [
    { ...manifest, id: randomUUID() },
    { ...manifest, base: '/new/' },
    { ...manifest, files: manifest.files.slice().reverse() },
    { ...manifest, files: [{ ...first, sha256: 'f'.repeat(64) }, ...manifest.files.slice(1)] },
    { ...manifest, inputs },
    { ...manifest, inputs: { unstable: true } },
  ]) {
    assert.equal(compareExpectation(m, pin).reference, 'mismatch');
  }
  for (const v of [
    null,
    {},
    true,
    'bad',
    { unstable: false },
    { ...inputs, path: 'x' },
    { ...inputs, unstable: true },
  ])
    assert.throws(() => validateManifest({ ...manifest, inputs: v }));
});
test('direct API blocks a swapped pin, missing inputs or unstable evidence before HTTP', async (t) => {
  const a = await fixture(t),
    b = await fixture(t);
  const expect = await snapshot({ manifest: a.manifest });
  const target = { url: 'http://127.0.0.1:1/', manifest: b.manifest };
  for (const [options, code] of [
    [{ expect }, 'REFERENCE_MISMATCH'],
    [{ requireInputs: true }, 'INPUTS_UNKNOWN'],
    [{ expect: await snapshot({ root: a.dir, inputs: { files: ['entry.js'] } }) }, 'INPUTS_UNKNOWN'],
    [
      { requireInputs: true, manifest: { ...a.manifest, inputs: { unstable: true } } },
      'INPUTS_UNSTABLE',
    ],
  ]) {
    const result = await verify({ ...target, ...options });
    assert.equal(result.issues[0].code, code);
    assert.equal(result.documents, 0);
  }
});
test('CLI validates arguments and works without Git when not requested', async (t) => {
  const dir = await temporary(t);
  await mkdir(join(dir, '.git'));
  await writeFile(join(dir, 'a'), 'ok');
  const call = (...args) => cli(dir, args, { PATH: '' });
  const args = ['snapshot', '--output', 'pin', '--input', 'a'];
  assert.equal((await call(...args)).code, 0);
  const old = await readFile(join(dir, 'pin'), 'utf8');
  for (const flags of [
    args,
    ['snapshot', '--input', 'a'],
    ['snapshot', '--output', 'x'],
    ['snapshot', '--input', '.env', '--output', 'new'],
    [...args, '--git'],
    [...args, '--task-id', 'wrong'],
    ['run', '--expect', 'missing'],
    ['run', '--dir', 'here', '--manifest', 'x', '--input', 'a'],
    ['receipt', '--file', 'pin'],
  ]) {
    assert.equal((await call(...flags)).code, 2, JSON.stringify(flags));
  }
  assert.equal(await readFile(join(dir, 'pin'), 'utf8'), old);
  const demo = await call('demo', '--inputs', '--json');
  assert.equal(demo.code, 0, demo.stderr);
  assert.match(demo.stdout, /INPUTS_MISMATCH/);
});

const hex = 'b'.repeat(64);
const identity = () => ({
  runId: randomUUID(),
  taskId: randomUUID(),
  buildId: randomUUID(),
  manifestDigest: hex,
  expectationDigest: null,
  inputs: 'unknown',
  reference: 'unknown',
  mode: 'strict',
});
test('reject modified, incomplete or unexpected receipts, preserving JSON key order independence', () => {
  const r = receipt({
    ...identity(),
    attempts: 1,
    reportDigest: hex,
    inputsRequired: false,
    tests: 'passed',
    browser: 'verified',
    preflight: 'verified',
    schema: 1,
    exit: 0,
  });
  assert.equal(verifyReceipt(Object.fromEntries(Object.entries(r).reverse())), true);
  assert.equal(
    verifyReceipt(r, {
      runId: r.runId,
      taskId: r.taskId,
      manifestDigest: hex,
      reportDigest: hex,
      receiptDigest: r.receiptDigest,
    }),
    true,
  );
  for (const check of ['taskId', 'runId', 'manifestDigest', 'reportDigest', 'receiptDigest'])
    assert.equal(verifyReceipt(r, { [check]: 'bad' }), false);
  assert.equal(verifyReceipt(r, { requireInputs: true }), false);
  for (const key of Object.keys(r)) assert.equal(verifyReceipt({ ...r, [key]: 'bad' }), false, key);
  for (const val of [null, {}, [], { ...r, extra: 1 }, { ...r, exit: 1 }])
    assert.throws(() => validateReceipt(val));
});

test('the reporter rejects cross-run, project, repeated, sharded, stale and duplicate attachments', async (t) => {
  const dir = await temporary(t);
  const session = { ...identity(), reportDir: dir };
  const save = process.env.PLAYWRIGHT_WORKTREE_SESSION;
  process.env.PLAYWRIGHT_WORKTREE_SESSION = JSON.stringify(session);
  t.after(() => {
    if (save !== undefined) process.env.PLAYWRIGHT_WORKTREE_SESSION = save;
    else delete process.env.PLAYWRIGHT_WORKTREE_SESSION;
  });
  const reporter = new Reporter();
  const shard = { total: 2, current: 1 };
  reporter.onBegin({ shard });
  const tc = { id: 'a', repeatEachIndex: 1, parent: { project: () => ({ name: 'one' }) } };
  const attempt = (...args) => attemptId(session, ...args);
  const valid = {
    ...session,
    schema: 1,
    attemptId: attempt('a', 'one', 1, 0, shard),
    retry: 0,
    documents: 1,
    scripts: 0,
    externalScripts: 0,
    status: 'verified',
    issues: [],
  };
  const others = [
    { taskId: randomUUID() },
    { runId: randomUUID() },
    { buildId: randomUUID() },
    { manifestDigest: 'a'.repeat(64) },
    { retry: 1 },
    { inputs: 'match' },
    { documents: 0 },
    { scripts: -1 },
    { issues: [null] },
    ...[
      ['a', 'two', 1, 0, shard],
      ['b', 'one', 1, 0, shard],
      ['a', 'one', 0, 0, shard],
      ['a', 'one', 1, 1, shard],
      ['a', 'one', 1, 0, { ...shard, current: 2 }],
    ].map((x) => ({ attemptId: attempt(...x) })),
  ];
  const send = (...attachments) =>
    reporter.onTestEnd(tc, {
      retry: 0,
      status: 'passed',
      attachments: attachments.map((e) => ({
        name: 'playwright-worktree.json',
        body: Buffer.from(JSON.stringify(e)),
      })),
    });
  for (const bad of others) send({ ...valid, ...bad });
  send(valid, valid);
  send(valid);
  send();
  await reporter.onEnd({ status: 'passed' });
  const r = checkReport(await json(join(dir, 'browser.json')), session);
  assert.equal(r.issues.WRONG_ATTEMPT, others.length + 1);
  assert.equal(r.issues.NO_FIXTURE, 1);
  assert.equal(r.verified, 1);
  assert.equal(r.status, 'unverified');
  for (const bad of [
    { attempts: 30 },
    { runId: randomUUID() },
    { manifestDigest: hex.replace('b', 'c') },
    { status: 'verified' },
    { reportDigest: 'a'.repeat(64) },
  ])
    assert.throws(() => checkReport({ ...r, ...bad }, session));
});
test('a producer can issue both pins for one task, replay them in a monorepo and reject another task', async (t) => {
  const cwd = await temporary(t);
  const root = join(cwd, 'apps', 'web');
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'generated.js'), 'export default "foo"');
  const id = randomUUID();
  const saved = await cli(cwd, [
    'snapshot',
    '--root',
    'apps/web',
    '--task-id',
    id,
    '--input',
    'generated.js',
    '--output',
    'requested.json',
  ]);
  assert.equal(saved.code, 0, saved.stderr);
  const request = await readExpectation(join(cwd, 'requested.json'));
  assert.equal(request.taskId, id);
  const wrong = await cli(cwd, [
    'run',
    '--root',
    'apps/web',
    '--expect',
    'requested.json',
    '--task-id',
    randomUUID(),
  ]);
  assert.equal(wrong.code, 2);
  assert.match(wrong.stderr, /different task/);
  const m = (await fixture(t)).manifest;
  m.inputs = request.inputs;
  const dual = await snapshot({ root, inputs: { files: ['generated.js'] }, manifest: m, taskId: id });
  const comparison = compareExpectation(m, dual);
  assert.equal(comparison.reference, 'match');
  assert.equal(comparison.inputs, 'match');
  assert.equal(compareExpectation({ ...m, id: randomUUID() }, dual).reference, 'mismatch');
});
test('binary file batches stay deterministic across concurrent reads, including empty and partial buffers', async (t) => {
  const root = await temporary(t);
  const files = Array.from({ length: 15 }, (_, i) => 'module' + i);
  await Promise.all(
    files.map((file, i) =>
      writeFile(join(root, file), Buffer.alloc([0, 1, 65535, 65536, 65537][i % 5], i)),
    ),
  );
  const a = await fingerprintInputs({ files }, root);
  const b = await fingerprintInputs({ files: [...files].reverse() }, root);
  assert.deepEqual(a, b);
  await writeFile(join(root, files[8]), Buffer.alloc(65536, 92));
  assert.equal(compareInputs(a, await fingerprintInputs({ files }, root)), 'mismatch');
});
