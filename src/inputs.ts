import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, open, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

export interface InputOptions {
  /** Explicit paths relative to root, with forward slashes. */
  files: readonly string[];
  /** Include the Git commit. Never read a diff. */
  git?: boolean;
  /** Bind this selection to the local real root. */
  checkout?: boolean;
  /** Non-secret config revision assigned by the caller. */
  revision?: string;
}
export interface Fingerprint {
  scope: string;
  digest: string;
}
export type CapturedInputs = Fingerprint | { unstable: true };
export type InputStatus = 'match' | 'mismatch' | 'unknown' | 'unstable';

export const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const isDigest = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
export const isFingerprint = (v: Fingerprint | undefined): v is Fingerprint =>
  !!v && isDigest(v.scope) && isDigest(v.digest);

export function selection(files: readonly string[]) {
  if (!Array.isArray(files) || !files.length) throw new Error('Declare at least one --input file.');
  for (const file of files) {
    if (
      typeof file !== 'string' ||
      /[\\:*?"<>|\x00-\x1f]/.test(file) ||
      file
        .split('/')
        .some(
          (s) =>
            !s ||
            /[. ]$/.test(s) ||
            /^(?:\.env.*|\.git|\.ssh|\.aws|\.npmrc|\.netrc|\.pypirc|\.gnupg|\.git-credentials|id_(?:rsa|dsa|ecdsa|ed25519)|.*\.(?:pem|pfx|key|p12)|(?:con|prn|aux|nul|com\d|lpt\d)(?:\..*)?)$/i.test(
              s,
            ),
        )
    ) {
      throw new Error(
        'Use relative input files without secrets, .env files, Git internals or traversal.',
      );
    }
  }
  return [...new Set<string>(files)].sort();
}

async function commit(root: string) {
  try {
    const { stdout } = await promisify(execFile)('git', ['rev-parse', '--verify', 'HEAD'], {
      cwd: root,
      windowsHide: true,
      timeout: 5000,
      maxBuffer: 1024,
    });
    if (/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(stdout.trim())) return stdout.trim();
  } catch {
    /* Do not include process arguments or paths in errors. */
  }
  throw new Error('Cannot resolve Git HEAD. Check the checkout or omit --git.');
}

// Avoid whole-file reads, unbounded open handles and timestamps in the fingerprint.
async function fileDigest(root: string, file: string, buffer: Buffer) {
  const segments = file.split('/');
  let path = root;
  for (const part of segments.slice(0, -1)) {
    path = join(path, part);
    if (!(await lstat(path)).isDirectory()) throw new Error();
  }
  path = join(path, segments.at(-1)!);
  const stat = await lstat(path, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n) throw new Error();
  const fd = await open(path, 'r');
  try {
    const data = createHash('sha256');
    let position = 0;
    while (position < stat.size) {
      const { bytesRead } = await fd.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      data.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
      if (position > stat.size) throw new Error();
    }
    const end = await fd.stat({ bigint: true });
    if (
      stat.ino !== end.ino ||
      stat.dev !== end.dev ||
      stat.mtimeNs !== end.mtimeNs ||
      BigInt(position) !== stat.size ||
      end.size !== stat.size
    )
      throw new Error();
    return data.digest('hex');
  } finally {
    await fd.close();
  }
}

export function inputScope(options: InputOptions, files: readonly string[]) {
  return hash(['inputs-v1', files, !!options.git, !!options.checkout, options.revision !== undefined]);
}
export async function fingerprintInputs(options: InputOptions, root = '.'): Promise<Fingerprint> {
  const files = selection(options.files);
  if (
    options.revision !== undefined &&
    (typeof options.revision !== 'string' || !options.revision.trim())
  )
    throw new Error('Supply an opaque configuration revision.');
  const dir = await realpath(root).catch(() => {
    throw new Error('Cannot resolve the input root.');
  });
  const scope = inputScope(options, files);
  const data = createHash('sha256').update(
    JSON.stringify([
      scope,
      options.git ? await commit(dir) : null,
      options.checkout ? dir : null,
      options.revision ?? null,
    ]),
  );
  // Bound I/O to the default libuv pool and keep the reduction independent of completion order.
  const buffers = Array.from({ length: Math.min(files.length, 4) }, () => Buffer.allocUnsafe(65536));
  for (let i = 0; i < files.length; i += buffers.length) {
    const group = await Promise.all(
      files.slice(i, i + buffers.length).map((file, j) =>
        fileDigest(dir, file, buffers[j]!).catch(() => {
          throw new Error(
            'Cannot read input ' + (i + j + 1) + '. Use stable, regular files without links.',
          );
        }),
      ),
    );
    for (const digest of group) data.update(digest);
  }
  return { scope, digest: data.digest('hex') };
}

export async function trackInputs(
  options: InputOptions,
  root: string,
  captured?: (before: Fingerprint) => void,
) {
  const selected = { ...options, files: selection(options.files) };
  const before = await fingerprintInputs(selected, root);
  captured?.(before);
  return async (): Promise<CapturedInputs> => {
    const after = await fingerprintInputs(selected, root).catch(() => undefined);
    return before.digest === after?.digest ? before : { unstable: true };
  };
}

export function compareInputs(expected?: Fingerprint, actual?: CapturedInputs): InputStatus {
  if (actual && 'unstable' in actual) return 'unstable';
  if (!isFingerprint(expected) || !isFingerprint(actual) || expected.scope !== actual.scope)
    return 'unknown';
  return expected.digest === actual.digest ? 'match' : 'mismatch';
}
