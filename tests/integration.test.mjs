import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile, access, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from 'vite';
import { buildWorktree, readManifest, startPreview, verify } from 'playwright-worktree';
import { worktreePlugin } from 'playwright-worktree/vite';
import { temporary, cli, setupApp, runFolder, json, root } from './helpers.mjs';

const log = (result) => result.stdout + '\n' + result.stderr;
const browser = async (cwd, result) => json(join(runFolder(cwd, result), 'browser.json'));
const app = async (t) => {
  const dir = await temporary(t);
  await setupApp(dir);
  return dir;
};
const args = ['run', '--dir', 'built', '--manifest', 'expected.json'];

test('a checkout with a lazy script runs in Chromium and creates an isolated HTML report', async (t) => {
  const reports = await temporary(t);
  const result = await cli(root, [
    'run',
    '--root',
    'examples/checkout',
    '--report-dir',
    reports,
    '--',
    '--config',
    'examples/checkout/playwright.config.ts',
    '--project=chromium',
  ]);
  assert.equal(result.code, 0, log(result));
  const folder = join(reports, result.stdout.match(/Run ([a-f0-9-]{36})/)[1]);
  const report = await json(join(folder, 'browser.json'));
  assert.equal(report.status, 'verified');
  assert.equal(report.documents, 1);
  assert.equal(report.scripts, 2);
  await access(join(folder, 'html', 'index.html'));
  const port = result.stdout.match(/on port (\d+)/)[1];
  await assert.rejects(fetch('http://127.0.0.1:' + port + '/'));
});

test('Vite plugin writes an independent reference, respects base and yields to managed builds', async (t) => {
  const dir = await app(t);
  const file = join(dir, 'refs', 'preview.json');
  await build({
    root: dir,
    logLevel: 'error',
    base: '/shop/',
    plugins: [worktreePlugin({ manifestPath: file })],
  });
  const expected = await readManifest(file);
  assert.equal(expected.base, '/shop/');
  const preview = await startPreview({ dir: join(dir, 'dist'), manifest: expected });
  t.after(() => preview.close());
  assert.equal((await verify({ url: preview.url, manifest: expected })).status, 'verified');
  const result = await cli(dir, ['verify', '--url', preview.url, '--manifest', file, '--json']);
  assert.equal(result.code, 0, log(result));
  assert.equal(JSON.parse(result.stdout).status, 'verified');
  await writeFile(
    join(dir, 'vite.config.mjs'),
    `
  import {worktreePlugin} from 'playwright-worktree/vite';
  export default {base:'/shop/',plugins:[worktreePlugin({manifestPath:'refs/preview.json'})]};`,
  );
  const newer = await buildWorktree({
    root: dir,
    outDir: join(dir, 'other'),
    manifestPath: join(dir, 'other.json'),
  });
  assert.notEqual(newer.id, expected.id);
  assert.equal(newer.base, '/shop/');
  assert.equal((await readManifest(file)).id, expected.id);
});

test('a prebuilt artifact works locally and against a separate preview server', async (t) => {
  const dir = await app(t);
  const result = await cli(dir, ['build', '--out-dir', 'built', '--manifest', 'expected.json']);
  assert.equal(result.code, 0, log(result));
  const manifest = await readManifest(join(dir, 'expected.json'));
  const preview = await startPreview({ dir: join(dir, 'built'), manifest });
  t.after(() => preview.close());
  const local = await cli(dir, args);
  assert.equal(local.code, 0, log(local));
  assert.equal((await browser(dir, local)).buildId, manifest.id);
  const remote = await cli(dir, [
    'run',
    '--url',
    preview.url,
    '--manifest',
    'expected.json',
    '--',
    '--grep',
    'application',
  ]);
  assert.equal(remote.code, 0, log(remote));
  assert.notEqual(runFolder(dir, local), runFolder(dir, remote));
  assert.equal((await browser(dir, remote)).scripts, 1);
  assert.equal((await verify({ manifest, url: preview.url })).status, 'verified');
  const occupied = await cli(dir, [...args, '--port', new URL(preview.url).port]);
  assert.equal(occupied.code, 2);
  assert.match(occupied.stderr, /occupied/);
  assert.equal((await verify({ manifest, url: preview.url })).status, 'verified');
});

test('strict preflight catches a stale directory and stops before evaluating Playwright config', async (t) => {
  const dir = await app(t);
  const a = await buildWorktree({
    root: dir,
    outDir: join(dir, 'built'),
    manifestPath: join(dir, 'a.json'),
  });
  const b = await buildWorktree({
    root: dir,
    outDir: join(dir, 'alternative'),
    manifestPath: join(dir, 'expected.json'),
  });
  assert.notEqual(a.id, b.id);
  await writeFile(
    join(dir, 'playwright.config.mjs'),
    "import {writeFileSync} from 'node:fs'; writeFileSync('executed','bad');",
  );
  const result = await cli(dir, args);
  assert.equal(result.code, 2, log(result));
  assert.match(result.stderr, /WRONG_BUILD/);
  const report = await json(join(runFolder(dir, result), 'preflight.json'));
  assert.equal(report.status, 'mismatch');
  assert.equal(report.issues[0].observedId, a.id);
  await assert.rejects(access(join(dir, 'executed')));
  const html = join(dir, 'built', 'index.html');
  await writeFile(html, '<!doctype html><title>unmarked</title>');
  const unmarked = await cli(dir, args);
  assert.equal(unmarked.code, 2);
  assert.match(unmarked.stderr, /MISSING_MARKER/);
  await assert.rejects(access(join(dir, 'executed')));
});
test('post-preflight browser evidence catches mixed assets, unobserved loads and missing fixtures', async (t) => {
  const dir = await app(t);
  await writeFile(
    join(dir, 'site.spec.mjs'),
    `
   import {test,expect} from 'playwright-worktree/test';
   import {test as plain} from '@playwright/test';
   test('changed asset after preflight',async({page})=>{
    await page.route('**/*.js',route=>route.fulfill({contentType:'application/javascript',body:'document.title="unexpected"'}));
    await page.goto('./?secret=hidden');
    await expect(page).toHaveTitle('unexpected');
   });
   test('wrong build after preflight',async({page})=>{
    test.fail();
    await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<meta name="playwright-worktree" content="hidden"><p>stale</p>'}));
    await page.goto('./');
   });
   test('no document navigated',async({page})=>{await page.setContent('<title>unverified</title>');});
   test('entry blocked',async({page})=>{
     await page.route('**/*.js',route=>route.abort());await page.goto('./');
   });
   plain('missing fixture',async({page})=>{await page.goto('./');});
   test.skip('skipped tests do not require a navigation',async()=>{});
  `,
  );
  const result = await cli(dir, ['run']);
  assert.equal(result.code, 2, log(result));
  const report = await browser(dir, result);
  assert.equal(report.status, 'mismatch', log(result));
  assert.equal(report.skipped, 1);
  assert.equal(report.attempts, 5);
  for (const code of ['WRONG_BUILD', 'SCRIPT_CHANGED', 'NO_DOCUMENT', 'MISSING_SCRIPT', 'NO_FIXTURE'])
    assert.ok(report.issues[code], code + ' ' + JSON.stringify(report));
  assert.doesNotMatch(JSON.stringify(report), /hidden|127\.0\.0\.1/);
  const preflight = await json(join(runFolder(dir, result), 'preflight.json'));
  assert.equal(preflight.status, 'verified');
});
test('warn mode leaves the test result intact but reports missing browser evidence', async (t) => {
  const dir = await app(t);
  await writeFile(
    join(dir, 'site.spec.mjs'),
    `
  import {test} from 'playwright-worktree/test';
  test('no document',async({page})=>{await page.setContent('<p>ok</p>');});`,
  );
  const result = await cli(dir, ['run', '--mode', 'warn']);
  assert.equal(result.code, 0, log(result));
  assert.match(result.stderr, /NO_DOCUMENT/);
  assert.equal((await browser(dir, result)).unverified, 1);
});
test('a real application regression remains a failing test against a verified target', async (t) => {
  const dir = await app(t);
  await writeFile(
    join(dir, 'site.spec.mjs'),
    `
 import {test,expect} from 'playwright-worktree/test';
 test('app fails', async({page})=>{await page.goto('./');expect(await page.title()).toBe('missing');});`,
  );
  const result = await cli(dir, ['run']);
  assert.equal(result.code, 1, log(result));
  assert.equal((await browser(dir, result)).status, 'verified');
});
test('a missing reporter cannot silently produce a green run', async (t) => {
  const dir = await app(t);
  await writeFile(
    join(dir, 'playwright.config.mjs'),
    "export default {reporter:'line',use:{baseURL:process.env.PLAYWRIGHT_TEST_BASE_URL}}",
  );
  const result = await cli(dir, ['run']);
  assert.equal(result.code, 2, log(result));
  assert.match(result.stderr, /withWorktree/);
});
test('a later successful retry cannot hide the first wrong build', async (t) => {
  const dir = await app(t);
  await writeFile(
    join(dir, 'site.spec.mjs'),
    `
   import {test} from 'playwright-worktree/test';
   test('changed identity',async({page},info)=>{
    if(info.retry===0)await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<meta name="playwright-worktree" content="other">'}));
    await page.goto('./');
   });
 `,
  );
  const result = await cli(dir, ['run', '--', '--retries=1']);
  assert.equal(result.code, 2, log(result));
  const report = await browser(dir, result);
  assert.equal(report.verified, 1);
  assert.equal(report.mismatch, 1);
  assert.equal(report.status, 'mismatch');
});
test('an absolute URL that points to another running preview invalidates the run', async (t) => {
  const dir = await app(t);
  const output = join(dir, 'other');
  const manifest = await buildWorktree({
    root: dir,
    outDir: output,
    manifestPath: join(dir, 'other.json'),
  });
  const preview = await startPreview({ dir: output, manifest });
  t.after(() => preview.close());
  await writeFile(
    join(dir, 'site.spec.mjs'),
    `
  import {test} from 'playwright-worktree/test';
  test('wrong port',async({page})=>{await page.goto(process.env.OTHER_PREVIEW);});
 `,
  );
  const result = await cli(dir, ['run'], { OTHER_PREVIEW: preview.url });
  assert.equal(result.code, 2, log(result));
  assert.equal((await browser(dir, result)).issues.WRONG_ORIGIN, 1);
  assert.equal((await verify({ url: preview.url, manifest })).status, 'verified');
});
test('a directory with missing scripts is unverified before the suite starts', async (t) => {
  const dir = await app(t);
  const manifest = await buildWorktree({
    root: dir,
    outDir: join(dir, 'built'),
    manifestPath: join(dir, 'expected.json'),
  });
  const script = manifest.files.find((f) => f.path.endsWith('.js'));
  const path = join(dir, 'built', script.path);
  await rename(path, path + '.old');
  const run = await cli(dir, args);
  assert.equal(run.code, 2);
  assert.match(run.stderr, /MISSING_SCRIPT/);
  const summary = await readFile(join(runFolder(dir, run), 'summary.json'), 'utf8');
  assert.doesNotMatch(summary, /\.old|test with spaces/);
});
test('the browser demo is self-contained and exercises all five controls', async (t) => {
  const result = await cli(await temporary(t), ['demo', '--browser', '--json']);
  assert.equal(result.code, 0, log(result));
  const output = JSON.parse(result.stdout);
  assert.equal(output.engine, 'Chromium');
  assert.equal(output.steps.length, 5);
});

test('stylesheet checks reach both the HTTP verifier and the browser guard', async (t) => {
  const dir = await app(t);
  await writeFile(
    join(dir, 'main.js'),
    "import './theme.css'; document.querySelector('#result').textContent='Ready';",
  );
  await writeFile(join(dir, 'theme.css'), 'body{color: red}');
  const built = await cli(dir, ['build', '--out-dir', 'built', '--manifest', 'expected.json']);
  assert.equal(built.code, 0, log(built));
  const result = await cli(dir, [...args, '--stylesheets']);
  assert.equal(result.code, 0, log(result));
  assert.equal((await browser(dir, result)).stylesheets, 1);
  const manifest = await readManifest(join(dir, 'expected.json'));
  const css = manifest.files.find((f) => f.path.endsWith('.css'));
  const preview = await startPreview({ dir: join(dir, 'built'), manifest });
  t.after(() => preview.close());
  await writeFile(join(dir, 'built', css.path), 'body{color: blue}');
  const flags = ['verify', '--url', preview.url, '--manifest', 'expected.json', '--json'];
  assert.equal((await cli(dir, flags)).code, 0);
  const checked = await cli(dir, [...flags, '--stylesheets']);
  assert.equal(checked.code, 2, log(checked));
  assert.equal(JSON.parse(checked.stdout).issues[0].code, 'STYLESHEET_CHANGED');
  const warned = await cli(dir, [...args, '--stylesheets', '--mode', 'warn']);
  assert.equal(warned.code, 0, log(warned));
  assert.equal((await browser(dir, warned)).issues.STYLESHEET_CHANGED, 1);
});
