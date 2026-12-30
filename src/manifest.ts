import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, readdir, realpath, mkdir, writeFile, lstat, rename, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { isDigest, isFingerprint, type CapturedInputs } from './inputs.js';
import { inspectDocument } from './html.js';
export { inspectDocument, marker } from './html.js';

export interface BuildFile {
  /** A POSIX path relative to the build output. */
  path: string;
  sha256: string;
}

export interface Manifest {
  schema: 1;
  id: string;
  base: string;
  files: BuildFile[];
  inputs?: CapturedInputs;
}

export const uuid = () => randomUUID();
export const isId = (id: unknown): id is string =>
  typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
export const digest = (body: Uint8Array) => createHash('sha256').update(body).digest('hex');

export function basePath(base: string) {
  if (base === '' || base === './') return '/';
  if (
    !/^\/(?!\/)/.test(base) ||
    /[?#\\%\s]/.test(base) ||
    new URL(base, 'http://localhost').pathname !== base
  ) {
    throw new Error('Use a same-origin Vite base such as / or /app/.');
  }
  return base.endsWith('/') ? base : base + '/';
}

export function validPath(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    !/[\\:\x00-\x1f?#]/.test(path) &&
    path
      .split('/')
      .every((part) => part.length > 0 && part !== '.' && part !== '..' && !/[. ]$/.test(part))
  );
}

export function within(root: string, candidate: string) {
  const part = relative(root, candidate);
  return part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part);
}

export function validateManifest(input: unknown): Manifest {
  const m = input as Manifest | undefined;
  if (
    !m ||
    m.schema !== 1 ||
    !isId(m.id) ||
    typeof m.base !== 'string' ||
    basePath(m.base) !== m.base ||
    !Array.isArray(m.files)
  )
    throw new Error('Invalid worktree manifest. Rebuild the expected artifact.');
  if (m.inputs !== undefined) {
    const v = m.inputs;
    if (
      !v ||
      typeof v !== 'object' ||
      ('unstable' in v
        ? v.unstable !== true || Object.keys(v).length !== 1
        : !isFingerprint(v) || Object.keys(v).length !== 2)
    )
      throw new Error('Invalid build input evidence.');
  }
  const seen = new Set<string>();
  for (const file of m.files) {
    if (!file || !validPath(file.path) || seen.has(file.path) || !isDigest(file.sha256))
      throw new Error('Invalid or duplicate manifest entry.');
    seen.add(file.path);
  }
  if (!seen.has('index.html')) throw new Error('A static Vite build with index.html is required.');
  return m;
}

/** Hash known fields only. File order matters because issues refer to indexes. */
export function manifestDigest(manifest: Manifest) {
  const { schema, id, base, files, inputs } = validateManifest(manifest);
  const h = createHash('sha256').update(
    JSON.stringify([
      'worktree',
      schema,
      id,
      base,
      inputs && ('unstable' in inputs ? 'unstable' : [inputs.scope, inputs.digest]),
    ]),
  );
  for (const f of files) h.update(JSON.stringify([f.path, f.sha256]));
  return h.digest('hex');
}

export async function readManifest(file: string) {
  let value: unknown;
  try {
    value = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    throw new Error('Cannot read the manifest. Pass a JSON file from the expected build job.');
  }
  return validateManifest(value);
}

export async function createManifest(dir: string, id: string, base: string): Promise<Manifest> {
  const files: BuildFile[] = [];
  async function visit(name: string) {
    for (const entry of await readdir(resolve(dir, name), { withFileTypes: true })) {
      const path = name ? name + '/' + entry.name : entry.name;
      if (!validPath(path) || entry.isSymbolicLink())
        throw new Error('The build contains an unsupported file path or symbolic link.');
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) {
        const file = resolve(dir, path);
        if (path === 'index.html') {
          const bytes = await readFile(file);
          const { ids } = inspectDocument(bytes);
          if (ids.length !== 1 || ids[0] !== id)
            throw new Error(
              'The generated index must contain exactly one worktree marker. Check your HTML plugins.',
            );
          files.push({ path, sha256: digest(bytes) });
        } else {
          const h = createHash('sha256');
          for await (const chunk of createReadStream(file)) h.update(chunk);
          files.push({ path, sha256: h.digest('hex') });
        }
      }
    }
  }
  await visit('');
  return validateManifest({
    schema: 1,
    id,
    base: basePath(base),
    files: files.sort((a, b) => (a.path < b.path ? -1 : 1)),
  });
}

export async function writeManifest(manifest: Manifest, file: string, dir: string) {
  if (within(resolve(dir), resolve(file)))
    throw new Error('Keep the reference manifest outside the served directory.');
  await mkdir(dirname(file), { recursive: true });
  if (within(await realpath(dir), await realpath(dirname(file))))
    throw new Error('Keep the reference manifest outside the served directory.');
  const previous = await lstat(file).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') throw err;
  });
  if (previous && (!previous.isFile() || previous.nlink > 1))
    throw new Error('The manifest destination must be a regular file.');
  if (previous) {
    try {
      await readManifest(file);
    } catch {
      throw new Error('Refusing to overwrite an unrelated file. Select a dedicated manifest path.');
    }
  }
  const contents = JSON.stringify(manifest, null, 2) + '\n';
  if (!previous) {
    await writeFile(file, contents, { flag: 'wx' });
    return;
  }
  const next = file + '.' + uuid() + '.tmp';
  await writeFile(next, contents, { flag: 'wx' });
  try {
    await rename(next, file);
  } catch (error) {
    await unlink(next).catch(() => {});
    throw error;
  }
}
