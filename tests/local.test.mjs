import { createServer } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, rm, link, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  snapshot,
  writeExpectation,
  withLocalInputs,
  startPreview,
  verify,
  verifyReceipt,
  validateReceipt,
} from 'playwright-worktree';
import { receipt } from '../dist/receipt.js';
import { validLocal, validCounts } from '../dist/local.js';
import { temporary, cli, fixture } from './helpers.mjs';

const file = 'generated-result.txt';
const inputs = { files: [file] };
const write = (root, n) => writeFile(join(root, file), String(n));
async function local(t) {
  const root = await temporary(t);
  await write(root, 18);
  const expect = await snapshot({ root, inputs });
  return { root, expect };
}
for (const [a, b, status] of [
  [18, 18, 'match'],
  [17, 17, 'mismatch'],
  [17, 18, 'unstable'],
  [18, 17, 'unstable'],
  [17, 16, 'unstable'],
]) {
  test('local files ' + a + ' → ' + b + ' give ' + status, async (t) => {
    const opts = await local(t);
    await write(opts.root, a);
    const snapshotCopy = structuredClone(opts);
    const result = await withLocalInputs(opts, async () => {
      await write(opts.root, b);
      await writeFile(join(opts.root, 'unrelated.txt'), 'irrelevant');
      opts.expect.inputs.digest = '0'.repeat(64);
      opts.expect.selection.files[0] = 'unrelated.txt';
      return 42;
    });
    assert.equal(result.result, 42);
    assert.deepEqual(result.local, {
      before: a === 18 ? 'match' : 'mismatch',
      after: b === 18 ? 'match' : 'mismatch',
      status,
    });
    assert.ok(validLocal(result.local));
    assert.ok(!JSON.stringify(result.local).includes(file));
    await assert.rejects(
      withLocalInputs(snapshotCopy, () => {
        throw new Error('test failure');
      }),
      /test failure/,
    );
  });
}
test('missing files, hard links and a missing root produce a redacted unknown result', async (t) => {
  const opts = await local(t);
  const src = join(opts.root, file);
  const run = (fn) => withLocalInputs(opts, fn);
  const gone = await run(() => rm(src));
  assert.deepEqual(gone.local, {
    before: 'match',
    after: 'unknown',
    reason: 'unreadable',
    status: 'unknown',
  });
  const restored = await run(() => write(opts.root, 18));
  assert.equal(restored.local.status, 'unknown');
  await link(src, join(opts.root, 'duplicate'));
  assert.equal((await run(() => {})).local.reason, 'unreadable');
  opts.root = join(opts.root, 'missing-dir');
  assert.equal((await run(() => {})).local.reason, 'unreadable');
});
test('portable pins need explicit files, input scope and revision must agree', async (t) => {
  const { root } = await local(t);
  const recipe = { ...inputs, revision: 'secret-example' };
  const expect = await snapshot({ root, inputs: recipe, portable: true });
  await assert.rejects(
    withLocalInputs({ root, expect }, () => {}),
    /portable/,
  );
  await assert.rejects(
    withLocalInputs({ root, expect, inputs: { files: ['../secret'] } }, () => {}),
    /relative/,
  );
  for (const [selection, state] of [
    [inputs, 'unknown'],
    [recipe, 'match'],
    [{ ...recipe, checkout: true }, 'unknown'],
    [{ ...recipe, revision: 'different' }, 'mismatch'],
    [{ files: ['wrong'] }, 'unknown'],
  ]) {
    const { local } = await withLocalInputs({ root, expect, inputs: selection }, () => {});
    assert.equal(local.status, state);
    if (state === 'unknown') assert.equal(local.reason, 'scope');
    assert.doesNotMatch(JSON.stringify(local), /secret-example|generated-result/);
  }
  await assert.rejects(
    withLocalInputs({ root, expect: undefined }, () => {}),
    /pinned inputs/,
  );
});
test('a transient edit between identical endpoint reads is outside the guarantee', async (t) => {
  const opts = await local(t);
  const { local: reading } = await withLocalInputs(opts, async () => {
    await write(opts.root, 17);
    await write(opts.root, 18);
  });
  assert.equal(reading.status, 'match');
});
test('local evidence and counts reject impossible states', () => {
  for (const check of [
    null,
    {},
    { before: 'unknown', after: 'match', status: 'match' },
    { before: 'match', after: 'match', status: 'unstable' },
    { before: 'unknown', after: 'match', status: 'unknown', reason: 'scope' },
    { before: 'mismatch', after: 'match', status: 'mismatch' },
    { before: 'match', after: 'match', status: 'match', file },
  ])
    assert.equal(validLocal(check), false);
  for (const c of [
    undefined,
    {},
    { match: 0, unstable: 0, mismatch: 0, unknown: 0 },
    { match: 2, unstable: -1, mismatch: 0, unknown: 0 },
    { match: 1, mismatch: 0, unknown: 0, unstable: 0, extra: true },
  ])
    assert.equal(validCounts(c, 1), false);
});
async function site(t) {
  const { dir, manifest } = await fixture(t);
  const { root, expect } = await local(t);
  manifest.inputs = expect.inputs;
  const preview = await startPreview({ dir, manifest });
  t.after(() => preview.close());
  const target = { url: preview.url, manifest, expect };
  return { root, target };
}
test('same served build passes a remote check and fails a requested local check', async (t) => {
  const { root, target } = await site(t);
  const local = { ...target, root, requireLocalInputs: true };
  assert.equal((await verify(local)).local.status, 'match');
  await write(root, 17);
  const remote = await verify({ ...target, requireInputs: true });
  assert.equal(remote.status, 'verified');
  assert.ok(!('local' in remote));
  const result = await verify(local);
  assert.equal(result.status, 'mismatch');
  assert.equal(result.preview, 'verified');
  assert.equal(result.inputs, 'match');
  assert.equal(result.local.status, 'mismatch');
  assert.equal(result.issues.at(-1).code, 'LOCAL_INPUTS_MISMATCH');
  await rm(join(root, file));
  const missing = await verify(local);
  assert.equal(missing.status, 'unverified');
  assert.equal(missing.preview, 'verified');
  assert.equal(missing.issues.at(-1).code, 'LOCAL_INPUTS_UNKNOWN');
  await assert.rejects(verify({ ...target, root }), /requireLocalInputs/);
  await assert.rejects(verify({ ...local, expect: undefined }), /pinned inputs/);
});
test('local match cannot override different or missing build inputs', async (t) => {
  const { root, target } = await site(t);
  for (const bad of [{ ...target.expect.inputs, digest: 'a'.repeat(64) }, undefined]) {
    const out = await verify({
      ...target,
      manifest: { ...target.manifest, inputs: bad },
      root,
      requireLocalInputs: true,
    });
    assert.equal(out.preview, 'not-run');
    assert.equal(out.documents, 0);
    assert.equal(out.local.status, 'match');
    assert.equal(out.status, bad ? 'mismatch' : 'unverified');
  }
});
test('CLI reports independent preview and local states, including portable selections', async (t) => {
  const { root, target } = await site(t);
  const cwd = join(root, 'cwd');
  await mkdir(cwd);
  await writeFile(join(cwd, 'manifest'), JSON.stringify(target.manifest));
  await writeExpectation(join(cwd, 'pin'), target.expect);
  await writeExpectation(join(cwd, 'portable'), await snapshot({ root, inputs, portable: true }));
  const call = (...args) => cli(cwd, ['verify', '--url', target.url, '--manifest', 'manifest', ...args]);
  const flags = ['--root', root, '--expect', 'pin', '--require-local-inputs'];
  assert.equal((await call(...flags)).code, 0);
  assert.equal((await call('--root', root)).code, 2);
  assert.equal((await call('--require-local-inputs')).code, 2);
  const p = ['--expect', 'portable', '--require-local-inputs', '--root', root];
  assert.equal((await call(...p)).code, 2);
  assert.equal((await call(...p, '--input', file)).code, 0);
  await write(root, 17);
  const r = await call(...flags, '--json');
  assert.equal(r.code, 2);
  assert.equal(JSON.parse(r.stdout).preview, 'verified');
  assert.equal(JSON.parse(r.stdout).local.status, 'mismatch');
  assert.doesNotMatch(r.stdout, /generated-result|test with spaces/);
  assert.match((await call(...flags)).stdout, /Preflight verified.*Local files mismatch/);
});

test('v2 binds local fields and counts, keeps v1 portable and rejects downgrades', () => {
  const base = {
    schema: 1,
    runId: 'dbf2efe9-4c12-49fd-8bc0-a6fe2179c751',
    taskId: 'c6dff8d8-25d5-4db4-bcd1-d37666ebd74c',
    buildId: '9ef6a1a1-8774-4c02-bc30-910530332c88',
    mode: 'strict',
    expectationDigest: '1'.repeat(64),
    manifestDigest: '2'.repeat(64),
    inputs: 'match',
    reference: 'unknown',
    inputsRequired: true,
    preflight: 'verified',
    browser: 'verified',
    tests: 'passed',
    attempts: 1,
    reportDigest: '3'.repeat(64),
    exit: 0,
  };
  const v1 = receipt(base);
  assert.ok(verifyReceipt(v1));
  assert.ok(!verifyReceipt(v1, { requireLocalInputs: true }));
  assert.ok(!verifyReceipt(v1, { localEachAttempt: true }));
  const local = { status: 'match', before: 'match', after: 'match' };
  const localAttempts = { match: 1, mismatch: 0, unstable: 0, unknown: 0 };
  const plain = receipt({ ...base, schema: 2, local, localAttempts: null });
  const v2 = receipt({ ...base, schema: 2, local, localAttempts });
  assert.ok(verifyReceipt(plain, { requireLocalInputs: true }));
  assert.ok(!verifyReceipt(plain, { localEachAttempt: true }));
  assert.ok(verifyReceipt(v2, { localEachAttempt: true }));
  assert.ok(verifyReceipt({ ...v2, local: { before: 'match', after: 'match', status: 'match' } }));
  for (const edit of [
    { schema: 1 },
    { localAttempts: null },
    { localAttempts: { ...localAttempts, match: 0, unstable: 1 } },
    { local: { ...local, after: 'mismatch' } },
    { local: { ...local, extra: true } },
    { local: undefined },
    { localAttempts: undefined },
    { path: 'private' },
  ]) {
    assert.throws(() => validateReceipt({ ...v2, ...edit }));
    assert.equal(verifyReceipt({ ...v2, ...edit }), false);
  }
  const changed = receipt({
    ...base,
    schema: 2,
    local: { ...local, after: 'mismatch', status: 'unstable' },
    localAttempts,
  });
  assert.throws(() => validateReceipt(changed));
});

test('verify samples after fetching the last asset, including changes between two wrong values', async (t) => {
  const { manifest, html, script } = await fixture(t);
  const { root, expect } = await local(t);
  manifest.inputs = expect.inputs;
  let next;
  const server = createServer(async (req, res) => {
    if (req.url === '/entry.js') {
      await write(root, next);
      res.end(script);
    } else res.end(html);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  for (const [initial, final] of [
    [18, 17],
    [17, 18],
    [17, 16],
  ]) {
    await write(root, initial);
    next = final;
    const r = await verify({ url, manifest, root, expect, requireLocalInputs: true });
    assert.equal(r.preview, 'verified');
    assert.equal(r.status, 'unverified');
    assert.equal(r.local.status, 'unstable');
    assert.equal(r.issues.at(-1).code, 'LOCAL_INPUTS_UNSTABLE');
  }
});
