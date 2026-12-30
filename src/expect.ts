import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  fingerprintInputs,
  selection,
  isFingerprint,
  isDigest,
  compareInputs,
  type Fingerprint,
  type InputOptions,
  type InputStatus,
} from './inputs.js';
import { isId, uuid, manifestDigest, type Manifest } from './manifest.js';

export interface Expectation {
  schema: 1;
  kind: 'worktree-expectation';
  taskId: string;
  manifestDigest?: string;
  inputs?: Fingerprint;
  /** Private recipe. Omitted from portable pins, manifests, receipts and test reports. */
  selection?: { files: string[]; git: boolean; checkout: boolean; revision: boolean };
}

export interface SnapshotOptions {
  root?: string;
  inputs?: InputOptions;
  manifest?: Manifest;
  taskId?: string;
  portable?: boolean;
}

export function validateExpectation(value: unknown): Expectation {
  const v = value as Expectation;
  const s = v?.selection;
  if (
    !v ||
    v.schema !== 1 ||
    v.kind !== 'worktree-expectation' ||
    !isId(v.taskId) ||
    (v.inputs === undefined && v.manifestDigest === undefined) ||
    (v.inputs !== undefined && !isFingerprint(v.inputs)) ||
    (v.manifestDigest !== undefined && !isDigest(v.manifestDigest)) ||
    (s !== undefined &&
      (!s ||
        !v.inputs ||
        typeof s.git !== 'boolean' ||
        typeof s.checkout !== 'boolean' ||
        typeof s.revision !== 'boolean'))
  )
    throw new Error('Invalid expectation. Use a snapshot from the requesting task.');
  if (s) selection(s.files);
  return v;
}

export async function snapshot({
  root,
  inputs,
  manifest,
  taskId = uuid(),
  portable,
}: SnapshotOptions): Promise<Expectation> {
  const result: Expectation = { schema: 1, kind: 'worktree-expectation', taskId };
  if (manifest) result.manifestDigest = manifestDigest(manifest);
  if (inputs) {
    const files = selection(inputs.files);
    result.inputs = await fingerprintInputs({ ...inputs, files }, root);
    if (!portable)
      result.selection = {
        files,
        git: !!inputs.git,
        checkout: !!inputs.checkout,
        revision: inputs.revision !== undefined,
      };
  }
  return validateExpectation(result);
}

export async function writeExpectation(file: string, expected: Expectation) {
  const data = JSON.stringify(validateExpectation(expected), null, 2) + '\n';
  try {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, data, { flag: 'wx', mode: 0o600 });
  } catch {
    throw new Error('Cannot create snapshot. Choose a new private file outside the build.');
  }
}

export async function readExpectation(file: string): Promise<Expectation> {
  try {
    return validateExpectation(JSON.parse(await readFile(file, 'utf8')));
  } catch {
    throw new Error('Cannot read the expectation. Pass a valid snapshot from the requesting task.');
  }
}

export interface Comparison {
  manifestDigest: string;
  reference: 'match' | 'mismatch' | 'unknown';
  inputs: InputStatus;
}
export function compareExpectation(manifest: Manifest, expect?: Expectation): Comparison {
  if (expect) validateExpectation(expect);
  const actual = manifestDigest(manifest);
  return {
    manifestDigest: actual,
    reference: !expect?.manifestDigest
      ? 'unknown'
      : expect.manifestDigest === actual
        ? 'match'
        : 'mismatch',
    inputs: compareInputs(expect?.inputs, manifest.inputs),
  };
}
export function failure(c: Comparison, expect?: Expectation, requireInputs = false) {
  if (c.reference === 'mismatch') return 'REFERENCE_MISMATCH';
  if (c.inputs === 'unstable') return 'INPUTS_UNSTABLE';
  if (c.inputs === 'mismatch') return 'INPUTS_MISMATCH';
  if ((expect?.inputs || requireInputs) && c.inputs !== 'match') return 'INPUTS_UNKNOWN';
}
