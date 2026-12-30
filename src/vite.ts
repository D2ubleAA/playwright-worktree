import type { Plugin, ResolvedConfig } from 'vite';
import { trackInputs, type InputOptions } from './inputs.js';
import { resolve } from 'node:path';
import { marker, createManifest, writeManifest, uuid, basePath, within } from './manifest.js';

export interface WorktreePluginOptions {
  /** Relative to Vite's root. Keep this file with the CI build, outside dist. */
  manifestPath?: string;
  inputs?: InputOptions;
}
const managedName = 'playwright-worktree:managed';

function stamp(current: () => string | undefined): NonNullable<Plugin['transformIndexHtml']> {
  return {
    order: 'post',
    handler() {
      const id = current();
      if (!id) return;
      return [{ tag: 'meta', attrs: { name: marker, content: id }, injectTo: 'head-prepend' }];
    },
  };
}

/** Integrates with an existing vite build. CLI-managed builds supply their own marker. */
export function worktreePlugin(options: WorktreePluginOptions = {}): Plugin {
  let config: ResolvedConfig;
  let enabled = false;
  let finish: Awaited<ReturnType<typeof trackInputs>> | undefined;
  let file: string;
  let id: string;
  return {
    name: 'playwright-worktree',
    apply: 'build',
    enforce: 'post',
    async configResolved(resolved) {
      config = resolved;
      enabled = !resolved.plugins.some((p) => p.name === managedName) && !resolved.build.ssr;
      if (!enabled) return;
      if (resolved.build.watch) throw new Error('Use a one-off production build instead of watch mode.');
      file = resolve(config.root, options.manifestPath ?? '.playwright-worktree/manifest.json');
      if (within(resolve(config.root, config.build.outDir), file))
        throw new Error('The manifest must be outside the output directory.');
      id = uuid();
      finish = options.inputs && (await trackInputs(options.inputs, config.root));
    },
    transformIndexHtml: stamp(() => (enabled ? id : undefined)),
    writeBundle: {
      order: 'post',
      async handler(output) {
        if (!enabled || !output.dir) return;
        const dir = resolve(config.root, output.dir);
        const manifest = await createManifest(dir, id, config.base);
        if (finish) manifest.inputs = await finish();
        await writeManifest(manifest, file, dir);
      },
    },
  };
}

export function managedPlugin(dir: string, id: string, setBase: (base: string) => void): Plugin {
  return {
    name: managedName,
    apply: 'build',
    enforce: 'post',
    configResolved(config) {
      if (
        resolve(config.root, config.build.outDir) !== dir ||
        config.build.watch ||
        config.build.ssr ||
        config.build.lib ||
        !config.build.write
      )
        throw new Error('A static client build in the selected output directory is required.');
      setBase(basePath(config.base));
    },
    transformIndexHtml: stamp(() => id),
  };
}
