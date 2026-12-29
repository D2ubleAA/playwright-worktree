import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inspectDocument } from '../dist/html.js';
import { inspectConfig } from '../dist/config-scan.js';
import { contentType } from '../dist/content-type.js';
import { doctor, startPreview, verify } from 'playwright-worktree';
import { temporary, fixture } from './helpers.mjs';

const read = (text) => inspectDocument(Buffer.from(text));

test('HTML scanner skips comments, templates, script strings and other inert text', () => {
  const fake = '<meta name="playwright-worktree" content="other"><script src="unused.js"></script>';
  const doc = read(`
    <!doctype html>
    <!-- ${fake} -->
    <template><template>${fake}</template></template>
    <textarea>${fake}</textarea><noscript>${fake}</noscript>
    <style>body::before{content:'<base href="ignored">'}</style>
    <script>const text='<meta name="playwright-worktree" content="wrong">';</script>
    <div title='ignored > ${fake}'>ok</div>
    <META CONTENT='real' NAME=playwright-worktree>
    <script type="application/json" src="data.json"></script>
    <script nomodule src="legacy.js"></script>
    <script type=module src=/main.js></script>
 `);
  assert.deepEqual(doc, { stylesheets: [], ids: ['real'], scripts: ['/main.js'], base: undefined });
});

test('static HTML covers the first base, attribute order, duplicate attributes and escaped URLs', () => {
  const doc = read(`<base href="/shop/"><base href="ignored">
 <meta content='B' name='playwright-worktree' content='A'>
 <script TYPE="MODULE" data-attr="x>y" SRC="entry&#46;js?a=1&amp;b=2" src="old"></script>
 <script src="&#x2f;js&#47;bundle.js"></script>`);
  assert.deepEqual(doc, {
    stylesheets: [],
    ids: ['B'],
    base: '/shop/',
    scripts: ['entry.js?a=1&b=2', '/js/bundle.js'],
  });
});
test('a malformed document cannot establish a trusted target', () => {
  for (const markup of [
    '<script src="broken">',
    '<meta name="playwright-worktree"',
    '<!-- unfinished',
    '<meta name="broken>',
  ])
    assert.throws(() => read(markup));
});
test('the preview serves standard Vite assets with browser-compatible media types', () => {
  const pairs = {
    'index.HTML': 'text/html',
    'app.mjs': 'text/javascript',
    'main.js': 'text/javascript',
    'main.css': 'text/css',
    'logo.svg': 'image/svg+xml',
    'logo.avif': 'image/avif',
    'font.woff2': 'font/woff2',
    'math.wasm': 'application/wasm',
    'manifest.webmanifest': 'application/manifest+json',
    'data.unsupported': 'application/octet-stream',
  };
  for (const [path, mime] of Object.entries(pairs)) assert.equal(contentType(path).split(';')[0], mime);
});
test('diagnosis ignores comments, regular expressions, string examples and computed values', () => {
  const input = [
    '// withWorktree({ reuseExistingServer:true })',
    'const note = "webServer: {reuseExistingServer:true}";',
    'const pattern = /a{3,5}b[)]/g;',
    'const other = `url: ${make({ command: "vite preview" })}`;',
    'export default defineConfig({',
    ' webServer: [{command: `vite preview --port ${port}`, port: 4173,',
    "   'reuseExistingServer': !process.env.CI /* runtime */}],",
    ' use:{baseURL: process.env.URL}',
    '});',
  ].join('\n');
  const data = inspectConfig(input);
  assert.equal(data.integrated, false);
  assert.deepEqual(
    data.props.map((o) => o.key),
    ['webServer', 'command', 'port', 'reuseExistingServer', 'baseURL'],
  );
  assert.equal(data.props[1].literal, undefined);
  assert.equal(data.props[2].expression, '4173');
  assert.equal(data.props[3].expression, '!process.env.CI');
  assert.equal(data.props[3].line, 7);
});
test('computed server options prompt manual review without printing any source strings', async (t) => {
  const root = await temporary(t);
  await writeFile(
    join(root, 'playwright.config.mts'),
    "export default {webServer: {command: 'vite preview' + flag, reuseExistingServer: env.SECRET},use:{baseURL: new URL('https://example.com/hidden')}}",
  );
  await writeFile(join(root, 'package.json'), '{}');
  const report = await doctor({ root });
  assert.deepEqual(
    report.findings.map((f) => f.code),
    ['DYNAMIC_COMMAND', 'DYNAMIC_REUSE', 'DYNAMIC_URL'],
  );
  assert.doesNotMatch(JSON.stringify(report), /SECRET|hidden/);
});
test('a real entry file can be verified without a parser, browser, framework or build tool', async (t) => {
  const app = await fixture(t);
  const server = await startPreview(app);
  t.after(() => server.close());
  const response = await fetch(server.url + 'entry.js');
  assert.match(response.headers.get('content-type'), /^text\/javascript/);
  assert.equal(await response.text(), await readFile(join(app.dir, 'entry.js'), 'utf8'));
  const evidence = await verify({ ...app, url: server.url });
  assert.equal(evidence.scripts, 1);
  assert.equal(evidence.status, 'verified');
});
