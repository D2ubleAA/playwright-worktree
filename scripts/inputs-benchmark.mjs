// Run after npm run build. A comparison only imports a local installation supplied by the caller.
import { createRequire } from 'node:module';
import { mkdtemp, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join, dirname, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const [mode, entry, dir] = process.argv.slice(2);
const self = fileURLToPath(import.meta.url);
const mib = (n) => +(n / 1048576).toFixed(2);
if (mode === 'worker') {
  const api = await import(pathToFileURL(entry).href);
  const measure = async (fn, rounds) => {
    const values = [];
    for (let i = 0; i < rounds + 2; i++) {
      const start = performance.now();
      await fn();
      if (i > 1) values.push(performance.now() - start);
    }
    values.sort((a, b) => a - b);
    return +values[Math.floor(values.length / 2)].toFixed(3);
  };
  const manifest = JSON.parse(
    await (await import('node:fs/promises')).readFile(join(dir, 'reference.json'), 'utf8'),
  );
  const preview = await api.startPreview({ manifest, dir });
  const result = { node: process.version, platform: process.platform };
  try {
    const http = async (expect) => {
      const r = await api.verify({ manifest, url: preview.url, expect });
      assert.equal(r.status, 'verified');
    };
    result.httpMs = await measure(() => http(), 31);
    global.gc();
    result.httpHeapMiB = mib(process.memoryUsage().heapUsed);
    result.httpRssMiB = mib(process.memoryUsage().rss);
    if (api.snapshot) {
      const expect = await api.snapshot({ manifest });
      result.pinnedHttpMs = await measure(() => http(expect), 31);
      for (const count of [10, 100, 2000]) {
        const files = Array.from({ length: count }, (_, i) => 'input' + i + '.txt');
        const before = await api.fingerprintInputs({ files }, dir);
        result['input' + count + 'Ms'] = await measure(
          async () => assert.deepEqual(await api.fingerprintInputs({ files }, dir), before),
          5,
        );
      }
      global.gc();
      result.inputsPeakRssMiB = mib(process.resourceUsage().maxRSS * 1024);
      result.inputsHeapMiB = mib(process.memoryUsage().heapUsed);
    }
    console.log(JSON.stringify(result));
  } finally {
    await preview.close();
  }
} else {
  const temp = await realpath(tmpdir());
  const root = await mkdtemp(join(temp, 'pwt-measure-'));
  try {
    const { createManifest, marker } = await import('../dist/manifest.js');
    const id = randomUUID();
    await writeFile(
      join(root, 'index.html'),
      '<meta name="' + marker + '" content="' + id + '"><script src="/entry.js"></script>',
    );
    await writeFile(join(root, 'entry.js'), 'window.loaded = true;');
    await writeFile(join(root, 'reference.json'), JSON.stringify(await createManifest(root, id, '/')));
    const bytes = Buffer.alloc(4096, 65);
    for (let i = 0; i < 2000; i += 8)
      await Promise.all(
        Array.from({ length: 8 }, (_, j) => writeFile(join(root, 'input' + (i + j) + '.txt'), bytes)),
      );
    const run = (file) =>
      JSON.parse(
        execFileSync(process.execPath, ['--expose-gc', self, 'worker', file, root], {
          encoding: 'utf8',
          windowsHide: true,
        }),
      );
    if (mode) console.log('Baseline', run(createRequire(import.meta.url).resolve(resolve(mode))));
    console.log('Current', run(fileURLToPath(new URL('../dist/index.js', import.meta.url))));
  } finally {
    const cleanup = await realpath(root);
    assert.equal(dirname(cleanup), temp);
    assert.match(basename(cleanup), /^pwt-measure-[A-Za-z0-9]+$/);
    await rm(cleanup, { recursive: true, force: true, maxRetries: 4 });
  }
}
