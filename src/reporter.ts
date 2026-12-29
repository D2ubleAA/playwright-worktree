import type { Reporter, TestCase, TestResult, FullResult } from '@playwright/test/reporter';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runtime } from './config.js';
import { guidance, type Evidence, type Status, type Code } from './verify.js';

export interface Summary {
  schema: 1;
  buildId: string;
  status: Status;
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
}
export default class WorktreeReporter implements Reporter {
  private session = runtime()!;
  private summary: Summary = {
    schema: 1,
    buildId: this.session.buildId,
    status: 'verified',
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
  };

  printsToStdio() {
    return false;
  }
  private issue(code: Code) {
    const s = this.summary;
    s.issues[code] = (s.issues[code] ?? 0) + 1;
  }
  onTestEnd(_test: TestCase, result: TestResult) {
    const s = this.summary;
    if (result.status === 'skipped') {
      s.skipped++;
      return;
    }
    s.attempts++;
    const attachment = result.attachments.find((a) => a.name === 'playwright-worktree.json');
    let evidence: Evidence | undefined;
    try {
      if (attachment?.body) evidence = JSON.parse(attachment.body.toString('utf8'));
    } catch {
      /* Missing or unusable evidence always counts as unverified. */
    }
    if (
      !evidence ||
      evidence.schema !== 1 ||
      evidence.buildId !== s.buildId ||
      !['verified', 'mismatch', 'unverified'].includes(evidence.status) ||
      (this.session.stylesheets && !Number.isSafeInteger(evidence.stylesheets)) ||
      !Array.isArray(evidence.issues)
    ) {
      s.unverified++;
      this.issue('NO_FIXTURE');
      return;
    }
    s[evidence.status]++;
    s.documents += evidence.documents;
    s.scripts += evidence.scripts;
    if (s.stylesheets !== undefined) s.stylesheets += evidence.stylesheets ?? 0;
    s.externalScripts += evidence.externalScripts;
    for (const i of evidence.issues) if (Object.hasOwn(guidance, i.code)) this.issue(i.code);
  }
  async onEnd(_result: FullResult) {
    const s = this.summary;
    if (!s.attempts) this.issue('NO_DOCUMENT');
    s.status = s.mismatch ? 'mismatch' : s.unverified || !s.attempts ? 'unverified' : 'verified';
    await writeFile(join(this.session.reportDir, 'browser.json'), JSON.stringify(s, null, 2) + '\n');
    if (s.status !== 'verified' && this.session.mode === 'strict') return { status: 'failed' as const };
  }
}
