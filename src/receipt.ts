import {
  localFields,
  counts,
  validCounts,
  validLocal,
  type LocalCheck,
  type LocalCounts,
} from './local.js';
import { hash, isDigest, type InputStatus } from './inputs.js';
import { isId } from './manifest.js';
import { validateExpectation, type Expectation, type Comparison } from './expect.js';
import type { Status } from './verify.js';

export interface Receipt {
  schema: 1 | 2;
  /** Present only on v2 receipts. Null counts mean run boundaries only. */
  local?: LocalCheck;
  localAttempts?: LocalCounts | null;
  runId: string;
  taskId: string;
  buildId: string | null;
  expectationDigest: string | null;
  manifestDigest: string | null;
  mode: 'strict' | 'warn';
  reference: Comparison['reference'];
  inputs: InputStatus;
  inputsRequired: boolean;
  preflight: Status | 'not-run';
  browser: Status | 'not-run';
  build: Status;
  tests: 'passed' | 'failed' | 'timedout' | 'interrupted' | 'not-run' | 'unknown';
  attempts: number;
  reportDigest: string | null;
  exit: number;
  receiptDigest: string;
}
export function expectationDigest(value: Expectation) {
  const e = validateExpectation(value);
  return hash(['task-v1', e.taskId, e.inputs?.scope, e.inputs?.digest, e.manifestDigest]);
}

const fields = [
  'schema',
  'runId',
  'taskId',
  'buildId',
  'expectationDigest',
  'manifestDigest',
  'mode',
  'reference',
  'inputs',
  'inputsRequired',
  'preflight',
  'browser',
  'build',
  'tests',
  'attempts',
  'reportDigest',
  'exit',
] as const;
const signable = (r: Omit<Receipt, 'receiptDigest'>) =>
  hash([
    ...fields.map((k) => r[k]),
    ...(r.schema === 2 ? [localFields(r.local!), r.localAttempts ? counts(r.localAttempts) : null] : []),
  ]);
const status = (a: string, b: string): Status =>
  a === 'mismatch' || b === 'mismatch'
    ? 'mismatch'
    : a === 'verified' && b === 'verified'
      ? 'verified'
      : 'unverified';

export function receipt(data: Omit<Receipt, 'receiptDigest' | 'build'>): Receipt {
  const record = { ...data, build: status(data.preflight, data.browser) };
  return { ...record, receiptDigest: signable(record) };
}

/** Check shape and content consistency, never publisher identity. */
export function validateReceipt(value: unknown): Receipt {
  const r = value as Receipt;
  const states = ['verified', 'unverified', 'mismatch', 'not-run'];
  if (
    !r ||
    typeof r.inputsRequired !== 'boolean' ||
    (r.schema !== 1 && r.schema !== 2) ||
    Object.keys(r).length !== fields.length + (r.schema === 2 ? 3 : 1) ||
    (r.schema === 2 &&
      (!Object.hasOwn(r, 'local') ||
        !Object.hasOwn(r, 'localAttempts') ||
        !r.inputsRequired ||
        !r.expectationDigest ||
        !validLocal(r.local) ||
        (r.localAttempts !== null && !validCounts(r.localAttempts, r.attempts)) ||
        (r.exit === 0 &&
          (r.inputs !== 'match' ||
            r.local.status !== 'match' ||
            (r.localAttempts && r.localAttempts.match !== r.attempts))))) ||
    !fields.every((k) => Object.hasOwn(r, k)) ||
    !Object.hasOwn(r, 'receiptDigest') ||
    !isId(r.runId) ||
    !isId(r.taskId) ||
    (r.buildId !== null && !isId(r.buildId)) ||
    [r.expectationDigest, r.manifestDigest, r.reportDigest].some((v) => v !== null && !isDigest(v)) ||
    !['strict', 'warn'].includes(r.mode) ||
    !states.includes(r.browser) ||
    !states.includes(r.preflight) ||
    r.build !== status(r.preflight, r.browser) ||
    !['passed', 'failed', 'timedout', 'interrupted', 'not-run', 'unknown'].includes(r.tests) ||
    !['unknown', 'match', 'mismatch'].includes(r.reference) ||
    !['unknown', 'match', 'mismatch', 'unstable'].includes(r.inputs) ||
    !Number.isSafeInteger(r.attempts) ||
    r.attempts < 0 ||
    !Number.isSafeInteger(r.exit) ||
    r.exit < 0 ||
    (r.browser === 'not-run') !== (r.reportDigest === null) ||
    (r.browser === 'not-run' && (r.attempts !== 0 || !['unknown', 'not-run'].includes(r.tests))) ||
    (r.browser !== 'not-run' &&
      (!r.manifestDigest ||
        !r.buildId ||
        r.preflight === 'not-run' ||
        ['unknown', 'not-run'].includes(r.tests))) ||
    (r.browser === 'verified' && !r.attempts) ||
    (!r.expectationDigest && (r.reference !== 'unknown' || ['match', 'mismatch'].includes(r.inputs))) ||
    r.receiptDigest !== signable(r)
  )
    throw new Error('Invalid or inconsistent worktree receipt.');
  return r;
}

export interface ReceiptChecks {
  expect?: Expectation;
  taskId?: string;
  runId?: string;
  receiptDigest?: string;
  manifestDigest?: string;
  reportDigest?: string;
  requireInputs?: boolean;
  requireLocalInputs?: boolean;
  localEachAttempt?: boolean;
}
/** Require a successful, fully observed test run. Supply independent pins to establish intent. */
export function verifyReceipt(value: unknown, checks: ReceiptChecks = {}): boolean {
  try {
    const r = validateReceipt(value),
      e = checks.expect;
    if (
      e &&
      (e.taskId !== r.taskId ||
        r.expectationDigest !== expectationDigest(e) ||
        (e.manifestDigest && (r.manifestDigest !== e.manifestDigest || r.reference !== 'match')) ||
        (e.inputs && r.inputs !== 'match'))
    )
      return false;
    return (
      (!(checks.requireLocalInputs || checks.localEachAttempt) || r.schema === 2) &&
      (!checks.localEachAttempt || !!r.localAttempts) &&
      r.exit === 0 &&
      r.tests === 'passed' &&
      r.build === 'verified' &&
      r.reference !== 'mismatch' &&
      (r.inputs === 'match' || (r.inputs === 'unknown' && !checks.requireInputs && !r.inputsRequired)) &&
      (['taskId', 'runId', 'manifestDigest', 'reportDigest', 'receiptDigest'] as const).every(
        (k) => checks[k] === undefined || r[k] === checks[k],
      )
    );
  } catch {
    return false;
  }
}
