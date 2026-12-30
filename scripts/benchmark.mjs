import { chromium } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildWorktree, startPreview, verify } from 'playwright-worktree';
import { observeContext } from 'playwright-worktree/test';
import assert from 'node:assert/strict';

const temp = await mkdtemp(join(tmpdir(), 'worktree-timing-'));
let preview, browser;
try {
  const dir = join(temp, 'dist');
  const manifest = await buildWorktree({
    root: 'examples/checkout',
    outDir: dir,
    manifestPath: join(temp, 'build.json'),
  });
  preview = await startPreview({ dir, manifest });
  const target = { url: preview.url, manifest };
  browser = await chromium.launch();
  const samples = { plain: [], observed: [], preflight: [] };
  for (let i = 0; i < 13; i++) {
    const start = performance.now();
    assert.equal((await verify(target)).status, 'verified');
    if (i) samples.preflight.push(performance.now() - start);
    for (const kind of i % 2 ? ['plain', 'observed'] : ['observed', 'plain']) {
      const context = await browser.newContext();
      try {
        const page = await context.newPage();
        const t = performance.now();
        const stop = kind === 'observed' ? observeContext(context, target) : null;
        await page.goto(preview.url);
        await page.getByRole('button').click();
        await page.getByText('Order confirmed 18').waitFor();
        if (stop) assert.equal((await stop()).status, 'verified');
        if (i) samples[kind].push(performance.now() - t);
      } finally {
        await context.close();
      }
    }
  }
  const median = (a) => {
    a.sort((x, y) => x - y);
    return (a[5] + a[6]) / 2;
  };
  console.log('Median milliseconds over 12 local runs. Browser startup and compilation are excluded.');
  for (const [name, values] of Object.entries(samples))
    console.log(name + ' ' + median(values).toFixed(1));
} finally {
  await browser?.close();
  await preview?.close();
  await rm(temp, { recursive: true, force: true });
}
