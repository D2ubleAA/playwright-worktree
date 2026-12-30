import { resolve } from 'node:path';
import { validateExpectation, type Expectation } from './expect.js';
import {
  compareInputs,
  fingerprintInputs,
  inputScope,
  selection,
  type InputOptions,
  type InputStatus,
  type Fingerprint,
} from './inputs.js';

type Reading = Exclude<InputStatus, 'unstable'>;
export interface LocalCheck {
  before: Reading;
  after: Reading;
  status: InputStatus;
  reason?: 'scope' | 'unreadable';
}
export type LocalCounts = Record<InputStatus, number>;
export interface LocalOptions {
  expect: Expectation;
  /** A trusted source directory. Defaults to the current working directory. */
  root?: string;
  /** Required for portable pins or when supplying a configuration revision. */
  inputs?: InputOptions;
}
export interface Plan {
  root: string;
  inputs: InputOptions;
  expected: Fingerprint;
}

// Only the caller or a trusted task snapshot may select paths. A manifest never can.
export function localPlan(expect?: Expectation, root = '.', inputs?: InputOptions): Plan {
  if (!expect || !validateExpectation(expect).inputs)
    throw new Error('Local checks require --expect with pinned inputs.');
  if (!root.trim()) throw new Error('Provide a non-empty local root.');
  const saved = expect.selection;
  const recipe = inputs ?? (saved && { files: saved.files, git: saved.git, checkout: saved.checkout });
  if (!recipe) throw new Error('Repeat --input and the original options for a portable snapshot.');
  return {
    root: resolve(root),
    expected: { ...expect.inputs! },
    inputs: {
      files: selection(recipe.files),
      git: !!recipe.git,
      checkout: !!recipe.checkout,
      revision: recipe.revision,
    },
  };
}

export async function readLocal(plan: Plan) {
  if (inputScope(plan.inputs, plan.inputs.files) !== plan.expected.scope) return;
  return fingerprintInputs(plan.inputs, plan.root).catch(() => undefined);
}

export async function finishLocal(plan: Plan, first?: Fingerprint): Promise<LocalCheck> {
  const last = await readLocal(plan);
  const before = compareInputs(plan.expected, first) as Reading;
  const after = compareInputs(plan.expected, last) as Reading;
  if (before === 'unknown' || after === 'unknown') {
    const reason =
      inputScope(plan.inputs, plan.inputs.files) !== plan.expected.scope ? 'scope' : 'unreadable';
    return { before, after, status: 'unknown', reason };
  }
  return { before, after, status: first!.digest === last!.digest ? before : 'unstable' };
}

/** Compare both endpoints against a task pin. The action's return value is kept separate. */
export async function withLocalInputs<T>(
  { expect, root, inputs }: LocalOptions,
  action: () => T | Promise<T>,
) {
  const plan = localPlan(expect, root, inputs);
  const first = await readLocal(plan);
  const result = await action();
  return { result, local: await finishLocal(plan, first) };
}

const readings = ['match', 'mismatch', 'unknown'];
export function validLocal(value: unknown): value is LocalCheck {
  const v = value as LocalCheck;
  if (!v || !readings.includes(v.before) || !readings.includes(v.after)) return false;
  const unknown = v.before === 'unknown' || v.after === 'unknown';
  if (
    Object.keys(v).length !== (unknown ? 4 : 3) ||
    !['before', 'after', 'status'].every((k) => Object.hasOwn(v, k))
  )
    return false;
  if (unknown)
    return (
      v.status === 'unknown' &&
      Object.hasOwn(v, 'reason') &&
      (v.reason === 'unreadable' ||
        (v.reason === 'scope' && v.before === 'unknown' && v.after === 'unknown'))
    );
  // Two different wrong versions can both disagree with the task.
  if (v.status === 'unstable') return v.before !== 'match' || v.after !== 'match';
  return v.before === v.after && v.status === v.before;
}
export function localFields(v: LocalCheck) {
  return [v.before, v.after, v.status, v.reason];
}
export function counts(c: LocalCounts) {
  return [c.match, c.mismatch, c.unstable, c.unknown];
}
export function validCounts(c: LocalCounts | undefined, attempts: number) {
  return (
    !!c &&
    Object.keys(c).length === 4 &&
    ['match', 'mismatch', 'unstable', 'unknown'].every((k) => Object.hasOwn(c, k)) &&
    counts(c).every((n) => Number.isSafeInteger(n) && n >= 0) &&
    counts(c).reduce((a, b) => a + b, 0) === attempts
  );
}
export const emptyCounts = (): LocalCounts => ({ match: 0, mismatch: 0, unstable: 0, unknown: 0 });
export function localMessage(v: LocalCheck) {
  const hint =
    v.reason === 'scope'
      ? ' Check the file list and Git, checkout and revision settings.'
      : v.reason
        ? ' Check that the selected files are readable, regular and stable.'
        : '';
  return 'Local files ' + v.status + ' (' + v.before + ' → ' + v.after + ')' + hint;
}
