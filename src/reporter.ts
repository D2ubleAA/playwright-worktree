import type { Reporter, TestCase, TestResult, FullResult, FullConfig } from '@playwright/test/reporter';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runtime, attemptId, type Runtime } from './config.js';
import { guidance, type Evidence, type Status, type Code } from './verify.js';
import { validLocal, counts, emptyCounts, localFields, validCounts, type LocalCounts } from './local.js';
import { hash, isDigest } from './inputs.js';
import type { Comparison } from './expect.js';

export interface Summary extends Comparison {
  schema: 1;
  runId: string;
  taskId: string;
  buildId: string;
  status: Status;
  tests: FullResult['status'];
  attempts: number;
  verified: number;
  mismatch: number;
  unverified: number;
  skipped: number;
  documents: number;
  scripts: number;
  externalScripts: number;
  stylesheets?: number;
  issues: Partial<Record<Code, number>>;
  localAttempts?: LocalCounts;
  attemptsDigest: string;
  reportDigest: string;
}
const count = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0;
const overall = (s: Summary) =>
  s.mismatch ? 'mismatch' : s.unverified || !s.attempts ? 'unverified' : 'verified';

function reportDigest(s: Summary) {
  return hash([
    s.schema,
    s.runId,
    s.taskId,
    s.buildId,
    s.manifestDigest,
    s.reference,
    s.inputs,
    s.status,
    s.tests,
    s.attempts,
    s.verified,
    s.mismatch,
    s.unverified,
    s.skipped,
    s.documents,
    s.scripts,
    s.externalScripts,
    s.stylesheets,
    Object.entries(s.issues).sort(),
    s.attemptsDigest,
    ...(s.localAttempts ? [counts(s.localAttempts)] : []),
  ]);
}
export function checkReport(s: Summary, session: Runtime) {
  if (
    s.schema !== 1 ||
    s.buildId !== session.buildId ||
    s.runId !== session.runId ||
    s.taskId !== session.taskId ||
    s.manifestDigest !== session.manifestDigest ||
    s.inputs !== session.inputs ||
    s.reference !== session.reference ||
    s.status !== overall(s) ||
    !['passed', 'failed', 'timedout', 'interrupted'].includes(s.tests) ||
    ![
      s.attempts,
      s.verified,
      s.unverified,
      s.mismatch,
      s.skipped,
      s.documents,
      s.scripts,
      s.externalScripts,
    ].every(count) ||
    s.attempts !== s.verified + s.mismatch + s.unverified ||
    (session.stylesheets && !count(s.stylesheets)) ||
    (session.localDigest ? !validCounts(s.localAttempts, s.attempts) : s.localAttempts !== undefined) ||
    !isDigest(s.attemptsDigest) ||
    s.reportDigest !== reportDigest(s)
  )
    throw new Error('Invalid browser report.');
  return s;
}

export default class WorktreeReporter implements Reporter {
  private session = runtime()!;
  private shard?: FullConfig['shard'];
  private records: string[] = [];
  private summary: Summary = {
    schema: 1,
    runId: this.session.runId,
    taskId: this.session.taskId,
    buildId: this.session.buildId,
    manifestDigest: this.session.manifestDigest,
    inputs: this.session.inputs,
    reference: this.session.reference,
    status: 'verified',
    tests: 'interrupted',
    attempts: 0,
    verified: 0,
    mismatch: 0,
    unverified: 0,
    skipped: 0,
    documents: 0,
    scripts: 0,
    externalScripts: 0,
    ...(this.session.stylesheets ? { stylesheets: 0 } : {}),
    issues: {},
    ...(this.session.localDigest ? { localAttempts: emptyCounts() } : {}),
    attemptsDigest: '',
    reportDigest: '',
  };
  printsToStdio() {
    return false;
  }
  onBegin(config: FullConfig) {
    this.shard = config.shard;
  }
  private issue(code: Code) {
    const s = this.summary;
    s.issues[code] = (s.issues[code] ?? 0) + 1;
  }
  onTestEnd(test: TestCase, result: TestResult) {
    const s = this.summary;
    const id = attemptId(
      this.session,
      test.id,
      test.parent.project()?.name ?? '',
      test.repeatEachIndex,
      result.retry,
      this.shard,
    );
    if (result.status === 'skipped') {
      s.skipped++;
      this.records.push(hash([id, 'skipped']));
      return;
    }
    s.attempts++;
    const files = result.attachments.filter((a) => a.name === 'playwright-worktree.json');
    let e: Evidence | undefined;
    try {
      if (files.length === 1 && files[0]?.body) e = JSON.parse(files[0].body.toString('utf8'));
    } catch {
      /* Missing or unusable evidence is never verified. */
    }
    if (
      !e ||
      e.schema !== 1 ||
      e.runId !== s.runId ||
      e.taskId !== s.taskId ||
      e.buildId !== s.buildId ||
      e.manifestDigest !== s.manifestDigest ||
      e.attemptId !== id ||
      e.retry !== result.retry ||
      e.reference !== s.reference ||
      e.inputs !== s.inputs ||
      !['verified', 'mismatch', 'unverified'].includes(e.status) ||
      ![e.documents, e.scripts, e.externalScripts].every(count) ||
      (this.session.stylesheets && !count(e.stylesheets)) ||
      !Array.isArray(e.issues) ||
      e.issues.some((i) => !i || !Object.hasOwn(guidance, i.code)) ||
      (e.status === 'verified' && (!e.documents || e.issues.length))
    ) {
      if (s.localAttempts) s.localAttempts.unknown++;
      s.unverified++;
      const reason = files.length ? 'WRONG_ATTEMPT' : 'NO_FIXTURE';
      this.issue(reason);
      this.records.push(hash([id, result.status, reason]));
      return;
    }
    if (s.localAttempts) s.localAttempts[validLocal(e.local) ? e.local.status : 'unknown']++;
    this.records.push(
      hash([
        id,
        result.status,
        e.status,
        e.documents,
        e.scripts,
        e.externalScripts,
        e.stylesheets,
        ...(s.localAttempts ? [validLocal(e.local) ? localFields(e.local) : null] : []),
        e.issues.map((i) => [i.code, i.resource, i.observedId]).sort(),
      ]),
    );
    s[e.status]++;
    s.documents += e.documents;
    s.scripts += e.scripts;
    s.externalScripts += e.externalScripts;
    if (s.stylesheets !== undefined) s.stylesheets += e.stylesheets ?? 0;
    for (const i of e.issues) this.issue(i.code);
  }
  async onEnd(result: FullResult) {
    const s = this.summary;
    if (!s.attempts) this.issue('NO_DOCUMENT');
    s.status = overall(s);
    s.tests = result.status;
    const attempts = createHash('sha256');
    for (const record of this.records.sort()) attempts.update(record);
    s.attemptsDigest = attempts.digest('hex');
    this.records.length = 0;
    s.reportDigest = reportDigest(s);
    await writeFile(join(this.session.reportDir, 'browser.json'), JSON.stringify(s, null, 2) + '\n');
    if (s.status !== 'verified' && this.session.mode === 'strict') return { status: 'failed' as const };
  }
}
