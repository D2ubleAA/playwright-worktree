import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { mkdir, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { trackInputs, type Fingerprint, type InputOptions } from './inputs.js';
import { managedPlugin } from './vite.js';
import { createManifest, uuid, within, writeManifest, type Manifest } from './manifest.js';

export function resolvePeer(name: string, root = process.cwd()) {
  try {
    return createRequire(resolve(root, 'package.json')).resolve(name);
  } catch {
    try {
      return createRequire(import.meta.url).resolve(name);
    } catch {
      throw new Error(
        'Install ' +
          (name.startsWith('@playwright/test') ? '@playwright/test' : name) +
          ' in your project to use this command.',
      );
    }
  }
}

export interface BuildOptions {
  root?: string;
  outDir: string;
  manifestPath: string;
  viteConfig?: string;
  inputs?: InputOptions;
}

/** Build only into a new or empty directory. Paths are relative to the caller. */
export async function buildWorktree(options: BuildOptions): Promise<Manifest> {
  return buildTracked(options);
}
// Let a managed run reuse the exact pre-build observation.
export async function buildTracked(
  options: BuildOptions,
  captured?: (before: Fingerprint) => void,
): Promise<Manifest> {
  const root = resolve(options.root ?? '.');
  const dir = resolve(options.outDir);
  const file = resolve(options.manifestPath);
  if (within(dir, file)) throw new Error('Keep the reference manifest outside the served directory.');
  await mkdir(dir, { recursive: true });
  if ((await readdir(dir)).length)
    throw new Error('Choose a new or empty output directory. Existing files are never cleared.');
  const vite: typeof import('vite') = await import(pathToFileURL(resolvePeer('vite', root)).href);
  const id = uuid();
  let base = '/';
  const finish = options.inputs && (await trackInputs(options.inputs, root, captured));
  await vite.build({
    root,
    configFile: options.viteConfig ? resolve(options.viteConfig) : undefined,
    logLevel: 'warn',
    build: { outDir: dir, emptyOutDir: false, write: true, watch: null },
    plugins: [
      managedPlugin(dir, id, (value) => {
        base = value;
      }),
    ],
  });
  const result = await createManifest(dir, id, base);
  if (finish) result.inputs = await finish();
  await writeManifest(result, file, dir);
  return result;
}
