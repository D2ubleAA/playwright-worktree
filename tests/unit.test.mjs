import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, writeFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import {
  doctor,
  startPreview,
  verify,
  validateManifest,
  readManifest,
  withWorktree,
} from 'playwright-worktree';
import { Monitor } from '../dist/verify.js';
import { basePath, createManifest, marker, uuid, writeManifest } from '../dist/manifest.js';
import { fixture, temporary, cli } from './helpers.mjs';

async function server(t, fn) {
  const s = createServer(fn);
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  t.after(() => {
    s.close();
    s.closeAllConnections();
  });
  return 'http://127.0.0.1:' + s.address().port + '/';
}
async function preview(t, app) {
  const p = await startPreview(app);
  t.after(() => p.close());
  return p.url;
}

test('the doctor parses TypeScript, nested scripts and local reuse without executing anything', async (t) => {
  const dir = await temporary(t);
  await writeFile(
    join(dir, 'package.json'),
    JSON.stringify({ scripts: { open: 'pnpm serve', serve: 'vite preview' } }),
  );
  await writeFile(
    join(dir, 'playwright.config.ts'),
    `
    import { writeFileSync } from 'node:fs';
    writeFileSync('executed','bad');
    // reuseExistingServer: false
    const config: object={webServer:{command:'npm run open',reuseExistingServer:!process.env.CI,url:'http://localhost:4173/private?key=secret'}};
    export default config;`,
  );
  const result = await cli(dir, ['doctor', '--json', '--fail-on-risk']);
  assert.equal(result.code, 2);
  assert.deepEqual(
    JSON.parse(result.stdout)
      .findings.map((f) => f.code)
      .sort(),
    ['FIXED_PORT', 'SERVER_REUSE', 'STALE_PREVIEW'],
  );
  assert.doesNotMatch(result.stdout, /secret|private/);
  await assert.rejects(access(join(dir, 'executed')));
});
test('native fresh build plus a dynamic port has no high-risk findings', async (t) => {
  const dir = await temporary(t);
  await writeFile(join(dir, 'package.json'), '{}');
  await writeFile(
    join(dir, 'playwright.config.mjs'),
    `
    // reuseExistingServer: true
    export default withWorktree({webServer:{command:'vite build && vite preview --port 0',reuseExistingServer:false}})`,
  );
  const result = await doctor({ root: dir });
  assert.equal(result.integrated, true);
  assert.deepEqual(result.findings, []);
});
test('doctor reports unknown input, expressions and external targets conservatively', async (t) => {
  const root = await temporary(t);
  assert.equal((await doctor({ root })).findings[0].code, 'NO_CONFIG');
  await writeFile(join(root, 'playwright.config.cjs'), 'module.exports = {');
  assert.ok((await doctor({ root })).findings.some((f) => f.code === 'UNREADABLE_CONFIG'));
  await writeFile(
    join(root, 'playwright.config.cjs'),
    "module.exports={use:{baseURL:'https://example.test/?token=hidden'},webServer:myConfig()}",
  );
  const codes = (await doctor({ root })).findings.map((f) => f.code);
  assert.ok(codes.includes('EXTERNAL_URL') && codes.includes('DYNAMIC_SERVER'));
});
test('normal Playwright invocations preserve their existing configuration', () => {
  const config = {
    webServer: { port: 1000, command: 'test' },
    use: { baseURL: 'http://localhost:1000' },
  };
  assert.equal(withWorktree(config), config);
});
test('manifest validation rejects unsafe paths, duplicates and invalid bases', async (t) => {
  const { manifest } = await fixture(t);
  assert.equal(validateManifest(manifest), manifest);
  for (const path of [
    '../asset',
    '/absolute',
    'a/../../b',
    'C:/data',
    'bad\\path',
    'aaa/.',
    'to. /file',
    'one//two',
    './test.js',
  ]) {
    assert.throws(() =>
      validateManifest({ ...manifest, files: [...manifest.files, { path, sha256: 'f'.repeat(64) }] }),
    );
  }
  assert.throws(() => validateManifest({ ...manifest, files: [...manifest.files, manifest.files[0]] }));
  for (const base of ['//host/', 'https://host/', '/../public', '/%2e%2e/', '/a?secret=1'])
    assert.throws(() => basePath(base));
  assert.equal(basePath('./'), '/');
  assert.equal(basePath('/app'), '/app/');
});
test('the build reference stays outside the output and rejects duplicate markers', async (t) => {
  const { dir, manifest, html } = await fixture(t);
  await assert.rejects(writeManifest(manifest, join(dir, 'manifest.json'), dir), /outside/);
  await writeFile(join(dir, 'index.html'), html + '<meta name="' + marker + '" content="duplicate">');
  await assert.rejects(createManifest(dir, manifest.id, '/'), /exactly one/);
  await assert.rejects(readManifest(join(dir, 'missing.json')), /manifest/);
});
test('only a previous valid manifest may be replaced', async (t) => {
  const app = await fixture(t);
  const dir = await temporary(t);
  const unrelated = join(dir, 'package.json');
  await writeFile(unrelated, '{"private":true}');
  await assert.rejects(writeManifest(app.manifest, unrelated, app.dir), /unrelated/);
  assert.equal(await readFile(unrelated, 'utf8'), '{"private":true}');
  const file = join(dir, 'expected.json');
  await writeManifest(app.manifest, file, app.dir);
  const next = { ...app.manifest, id: uuid() };
  await writeManifest(next, file, app.dir);
  assert.deepEqual(await readManifest(file), next);
});
test('real HTTP preflight checks the HTML, entry script and nested public path', async (t) => {
  const app = await fixture(t, '/app/');
  const url = await preview(t, app);
  const result = await verify({ ...app, url });
  assert.equal(result.status, 'verified');
  assert.equal(result.documents, 1);
  assert.equal(result.scripts, 1);
  assert.equal(new URL(url).pathname, '/app/');
  assert.equal((await fetch(new URL('/entry.js', url))).status, 404);
  assert.equal((await fetch(url + 'missing.js')).status, 404);
  assert.equal((await fetch(url + 'entry.js', { method: 'POST' })).status, 405);
  assert.equal((await fetch(url + 'account/orders', { headers: { Accept: 'text/html' } })).status, 200);
  await writeFile(join(app.dir, 'hidden.txt'), 'hidden');
  assert.equal((await fetch(url + 'hidden.txt')).status, 404);
  assert.equal((await fetch(url + '%2e%2e%2fhidden.txt')).status, 404);
});
test('a busy port never adopts or stops another preview', async (t) => {
  const app = await fixture(t);
  const url = await preview(t, app);
  await assert.rejects(startPreview({ ...app, port: Number(new URL(url).port) }), /occupied/);
  assert.equal((await verify({ ...app, url })).status, 'verified');
});
test('a different checkout returns the wrong build, even on HTTP 200', async (t) => {
  const a = await fixture(t);
  const b = await fixture(t);
  const result = await verify({ ...b, url: await preview(t, a) });
  assert.equal(result.status, 'mismatch');
  assert.equal(result.issues[0].code, 'WRONG_BUILD');
  assert.equal(result.issues[0].observedId, a.manifest.id);
});
test('changed HTML is rejected even with the expected marker', async (t) => {
  const app = await fixture(t);
  await writeFile(join(app.dir, 'index.html'), app.html + '<p>old page</p>');
  assert.equal((await verify({ ...app, url: await preview(t, app) })).issues[0].code, 'HTML_CHANGED');
});
test('mixed script bytes are detected even at the expected URL', async (t) => {
  const app = await fixture(t);
  await writeFile(join(app.dir, 'entry.js'), 'window.version="wrong";');
  const result = await verify({ ...app, url: await preview(t, app) });
  assert.equal(result.status, 'mismatch');
  assert.equal(result.issues[0].code, 'SCRIPT_CHANGED');
});
test('unmarked and missing documents are unverified and details stay private', async (t) => {
  const app = await fixture(t);
  const url = await server(t, (_req, res) => {
    res.setHeader('X-Secret', 'hidden');
    res.end('<h1>hidden</h1>');
  });
  const result = await verify({ ...app, url: url + 'hidden?key=hidden' });
  assert.equal(result.status, 'unverified');
  assert.equal(result.issues[0].code, 'MISSING_MARKER');
  assert.doesNotMatch(JSON.stringify(result), /hidden|127\.0\.0\.1/);
  const missing = await server(t, (_req, res) => {
    res.writeHead(404);
    res.end();
  });
  assert.equal((await verify({ ...app, url: missing })).issues[0].code, 'UNREADABLE');
});
test('preflight does not follow redirects, forward credentials, or wait forever', async (t) => {
  const app = await fixture(t);
  let hits = 0;
  const dest = await server(t, (_req, res) => {
    hits++;
    res.end(app.html);
  });
  const url = await server(t, (_req, res) => {
    res.writeHead(302, { Location: dest });
    res.end();
  });
  assert.equal((await verify({ ...app, url })).status, 'unverified');
  assert.equal(hits, 0);
  await assert.rejects(verify({ ...app, url: 'https://person:secret@example.com' }), /credentials/);
  const stalled = await server(t, () => {});
  assert.equal((await verify({ ...app, url: stalled, timeout: 80 })).status, 'unverified');
});
test('a previous navigation cannot supply a missing script for the next document', async (t) => {
  const app = await fixture(t);
  const url = 'http://localhost/';
  const monitor = new Monitor({ ...app, url });
  const page = {};
  const document = () => monitor.document(page, url, async () => Buffer.from(app.html));
  await document();
  await monitor.script(page, url + 'entry.js', async () => Buffer.from(app.script));
  await document();
  await monitor.script(page, 'https://cdn.example.com/entry.js', async () => {
    throw new Error('must not fetch');
  });
  assert.equal(monitor.finish().issues[0].code, 'MISSING_SCRIPT');
  assert.equal(monitor.result.externalScripts, 1);
});
test('an unexpected origin or local script never verifies', async (t) => {
  const app = await fixture(t);
  const monitor = new Monitor({ ...app, url: 'http://localhost/' });
  const page = {};
  await monitor.document(page, 'http://other.example/', async () => Buffer.from(app.html));
  await monitor.script(page, 'http://localhost/unknown.js', async () => Buffer.from(''));
  assert.deepEqual(
    monitor.finish().issues.map((i) => i.code),
    ['WRONG_ORIGIN', 'UNKNOWN_SCRIPT'],
  );
});
test('only opaque identifiers make it into diagnostics', async (t) => {
  const app = await fixture(t);
  const url = await server(t, (_req, res) =>
    res.end(app.html.replace(app.manifest.id, 'hidden-secret')),
  );
  const result = await verify({ ...app, url });
  assert.doesNotMatch(JSON.stringify(result), /hidden-secret/);
});
test('empty destination or conflicting CLI options are refused', async (t) => {
  const dir = await temporary(t);
  for (const args of [
    ['run', '--port', '65536'],
    ['run', '--mode', 'off'],
    ['run', '--dir', 'dist'],
    ['run', '--url', 'https://example.com', '--dir', 'dist', '--manifest', 'x'],
    ['run', '--', '--reporter=line'],
    ['verify', '--url', 'http://localhost'],
    ['build', '--root', ''],
  ]) {
    const result = await cli(dir, args);
    assert.equal(result.code, 2, args.join(' '));
  }
});
test('unrelated files cannot be removed by build', async (t) => {
  const dir = await temporary(t);
  await mkdir(join(dir, 'dist'));
  await writeFile(join(dir, 'dist', 'keep'), 'keep');
  const result = await cli(dir, ['build', '--out-dir', 'dist', '--manifest', 'expected.json']);
  assert.equal(result.code, 2);
  assert.equal(await readFile(join(dir, 'dist', 'keep'), 'utf8'), 'keep');
});
test('the HTTP demo can run without browser downloads', async (t) => {
  const result = await cli(await temporary(t), ['demo', '--json']);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).steps.length, 5);
  assert.equal(uuid().length, 36);
});

test('stylesheet verification is optional and ignores external, alternate and inactive links', async (t) => {
  const app = await fixture(t, '/shop/');
  const css = join(app.dir, 'theme.css');
  await writeFile(css, 'body { color: red }');
  const html =
    app.html +
    '<link rel="Preload StyleSheet" href="theme.css?v=1#fragment">' +
    '<link rel="stylesheet" href="https://example.invalid/ignore.css">' +
    '<link rel="alternate stylesheet" href="unused.css"><link disabled rel="stylesheet" href="unused.css">' +
    '<template><link rel="stylesheet" href="inert.css"></template>';
  await writeFile(join(app.dir, 'index.html'), html);
  app.manifest = await createManifest(app.dir, app.manifest.id, '/shop/');
  const url = await preview(t, app);
  const target = { url, manifest: app.manifest, stylesheets: true };
  const verified = await verify(target);
  assert.equal(verified.status, 'verified');
  assert.equal(verified.scripts, 1);
  assert.equal(verified.stylesheets, 1);
  await writeFile(css, 'body { color: blue }');
  assert.equal((await verify({ url, manifest: app.manifest })).status, 'verified');
  const mixed = await verify(target);
  assert.equal(mixed.status, 'mismatch');
  assert.equal(mixed.issues[0].code, 'STYLESHEET_CHANGED');
  assert.ok(!JSON.stringify(mixed).includes('theme.css'));
  const incomplete = new Monitor(target);
  const key = {};
  await incomplete.document(key, url, async () => Buffer.from(html));
  await incomplete.script(key, url + 'entry.js', async () => Buffer.from(app.script));
  assert.equal(incomplete.finish().issues[0].code, 'MISSING_STYLESHEET');
  const unknown = new Monitor(target);
  await unknown.asset(key, url + 'other.css', async () => Buffer.from(''), true);
  assert.equal(unknown.finish().issues[0].code, 'UNKNOWN_STYLESHEET');
});
