import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { resolvePeer } from './build.js';
import { createManifest, marker, uuid } from './manifest.js';
import { startPreview, type Preview } from './server.js';
import { fingerprintInputs } from './inputs.js';
import { snapshot } from './expect.js';
import { verify } from './verify.js';

export async function demo(useBrowser: boolean, inputs = false) {
  const temp = await mkdtemp(join(tmpdir(), 'playwright-worktree-demo-'));
  const servers: Preview[] = [];
  let browser: import('@playwright/test').Browser | undefined;
  try {
    if (useBrowser) {
      const pw = await import(pathToFileURL(resolvePeer('@playwright/test')).href);
      const chromium: typeof import('@playwright/test').chromium = pw.chromium ?? pw.default.chromium;
      browser = await chromium.launch();
    }
    const make = async (name: string, enabled: boolean) => {
      const dir = join(temp, name);
      const id = uuid();
      await mkdir(dir);
      await writeFile(
        join(dir, 'index.html'),
        '<!doctype html><meta name="' +
          marker +
          '" content="' +
          id +
          '">' +
          '<title>Checkout ' +
          name +
          '</title><button' +
          (enabled ? '' : ' disabled') +
          '>Buy</button><script src="/app.js"></script>',
      );
      const generated = join(temp, 'generated.js');
      await writeFile(generated, 'document.body.dataset.build = "' + name + '";');
      const captured = inputs ? await fingerprintInputs({ files: ['generated.js'] }, temp) : undefined;
      await writeFile(join(dir, 'app.js'), await readFile(generated));
      const manifest = await createManifest(dir, id, '/');
      if (captured) manifest.inputs = captured;
      const preview = await startPreview({ dir, manifest });
      servers.push(preview);
      return { manifest, url: preview.url, dir };
    };
    const buy = async (url: string) => {
      if (!browser) return !(await (await fetch(url)).text()).includes('<button disabled>');
      const page = await browser.newPage();
      try {
        await page.goto(url);
        return await page.getByRole('button', { name: 'Buy' }).isEnabled();
      } finally {
        await page.close();
      }
    };
    const a = await make('A', true);
    const expect = inputs
      ? await snapshot({ root: temp, inputs: { files: ['generated.js'] }, portable: true })
      : undefined;
    const b = await make('B', false);
    const c = await make('C', true);
    const extra: string[] = [];
    if (expect) {
      const { manifest } = b;
      const baseline = await verify({ url: b.url, manifest });
      const pinned = await verify({ url: b.url, manifest, expect, requireInputs: true });
      if (baseline.status !== 'verified' || pinned.inputs !== 'mismatch')
        throw new Error('The task input demo did not produce the expected results.');
      extra.push(
        'FALSE PASS  Task A received B and its matching manifest. The bytes check out.',
        'BLOCKED     INPUTS_MISMATCH. Task A pinned generated.js before the swap.',
      );
    }
    const before = await buy(a.url);
    const wrong = await verify({ url: a.url, manifest: b.manifest });
    const broken = await verify(b);
    const brokenButton = await buy(b.url);
    const fixed = await verify(c);
    const fixedButton = await buy(c.url);
    await writeFile(join(c.dir, 'app.js'), 'document.body.dataset.build = "A";');
    const mixed = await verify(c);
    if (
      !before ||
      wrong.status !== 'mismatch' ||
      brokenButton ||
      broken.status !== 'verified' ||
      !fixedButton ||
      fixed.status !== 'verified' ||
      !mixed.issues.some((i) => i.code === 'SCRIPT_CHANGED')
    ) {
      throw new Error('The checkout demo did not produce the expected results.');
    }
    return {
      engine: useBrowser ? 'Chromium' : 'HTTP',
      steps: [
        'FALSE PASS  Expected B, reused A. The Buy button is enabled on A.',
        'BLOCKED     The build marker belongs to A. B was never tested.',
        'REAL FAIL   B is isolated and verified. Its Buy button is disabled.',
        'PASS        C is verified. The corrected Buy button is enabled.',
        'BLOCKED     C still has the right HTML, but its JavaScript now comes from A.',
        ...extra,
      ],
    };
  } finally {
    await Promise.all(servers.map((s) => s.close()));
    await browser?.close();
    await rm(temp, { recursive: true, force: true });
  }
}
