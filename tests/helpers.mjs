import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createManifest, marker, uuid } from '../dist/manifest.js';
export const root = fileURLToPath(new URL('../', import.meta.url));
export const cliPath = join(root, 'dist', 'cli.js');
export const exec = promisify(execFile);
export const json = async (path) => JSON.parse(await readFile(path, 'utf8'));

export async function temporary(t) {
  const parent = join(root, '.playwright-worktree');
  await mkdir(parent, { recursive: true });
  const dir = await mkdtemp(join(parent, 'test with spaces '));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return dir;
}

export async function fixture(t, base = '/', script = 'window.version="A"') {
  const dir = await temporary(t);
  const id = uuid();
  const html =
    '<!doctype html><meta name="' +
    marker +
    '" content="' +
    id +
    '"><script src="./entry.js"></script><button>Buy</button>';
  await writeFile(join(dir, 'index.html'), html);
  await writeFile(join(dir, 'entry.js'), script);
  const manifest = await createManifest(dir, id, base);
  return { dir, manifest, html, script };
}
export async function cli(cwd, args, env = {}) {
  const options = {
    cwd,
    windowsHide: true,
    env: { ...process.env, ...env },
    timeout: 90000,
    maxBuffer: 2 ** 21,
  };
  delete options.env.FORCE_COLOR;
  delete options.env.PLAYWRIGHT_WORKTREE_SESSION;
  return exec(process.execPath, [cliPath, ...args], options).then(
    (r) => ({ ...r, code: 0 }),
    (err) => {
      if (typeof err.code !== 'number') throw err;
      return { stdout: err.stdout, stderr: err.stderr, code: err.code };
    },
  );
}
export async function setupApp(dir) {
  await writeFile(
    join(dir, 'index.html'),
    '<!doctype html><title>Test</title><div id="result">Loading</div><script type="module" src="./main.js"></script>',
  );
  await writeFile(join(dir, 'main.js'), 'document.querySelector("#result").textContent="Ready"');
  await writeFile(
    join(dir, 'playwright.config.mjs'),
    `
    import { withWorktree } from 'playwright-worktree';
    export default withWorktree({
      testDir:'.',testMatch:'**/site.spec.mjs',workers:1,reporter:'line',
      webServer:{command:'node does-not-exist.js',port:12345,reuseExistingServer:true},
      use:{baseURL:'http://127.0.0.1:1'},projects:[{name:'chromium',use:{browserName:'chromium',baseURL:'http://127.0.0.1:2'}}]
    });`,
  );
  await writeFile(
    join(dir, 'site.spec.mjs'),
    `
    import { test,expect } from 'playwright-worktree/test';
    test('application',async({page})=>{
      await page.goto('./');
      await expect(page.locator('#result')).toHaveText('Ready');
    });`,
  );
}
export function runFolder(cwd, r) {
  const match = r.stdout.match(/Run ([a-f0-9-]{36})/);
  if (!match) throw new Error(r.stderr + r.stdout);
  return resolve(cwd, '.playwright-worktree', match[1]);
}
