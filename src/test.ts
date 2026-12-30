import { readFile } from 'node:fs/promises';
import { hash } from './inputs.js';
import { readLocal, finishLocal, type Plan } from './local.js';
import { test as base, type BrowserContext, type Response } from '@playwright/test';
import { runtime, attemptId } from './config.js';
import { readManifest, manifestDigest } from './manifest.js';
import { message, Monitor, type Evidence, type Target } from './verify.js';

export { expect, mergeTests, mergeExpects } from '@playwright/test';

/** Start before navigation. Stop and await the evidence before closing the context. */
export function observeContext(context: BrowserContext, target: Target): () => Promise<Evidence> {
  const monitor = new Monitor(target);
  const pending = new Set<Promise<unknown>>();
  const listen = (response: Response) => {
    const req = response.request();
    const kind = req.resourceType();
    const style = kind === 'stylesheet';
    if (kind !== 'document' && kind !== 'script' && !(target.stylesheets && style)) return;
    if (response.status() >= 300 && response.status() <= 399 && response.status() !== 304) return;
    try {
      const frame = req.frame();
      if (frame.parentFrame()) return;
      const read = async () => {
        if (!response.ok() || response.fromServiceWorker()) throw new Error('Unobservable response.');
        return response.body();
      };
      const key = frame.page();
      const p =
        kind === 'document'
          ? monitor.document(key, response.url(), read)
          : monitor.asset(key, response.url(), read, style);
      pending.add(p);
      void p.finally(() => pending.delete(p));
    } catch {
      monitor.issue('UNREADABLE');
    }
  };
  context.on('response', listen);
  return async () => {
    context.off('response', listen);
    await Promise.all(pending);
    return monitor.finish();
  };
}

export const test = base.extend<{ worktreeGuard: void }>({
  worktreeGuard: [
    async ({ context }, use, testInfo) => {
      const session = runtime();
      if (!session) {
        await use();
        return;
      }
      const manifest = await readManifest(session.manifestPath);
      if (manifest.id !== session.buildId || manifestDigest(manifest) !== session.manifestDigest)
        throw new Error('The build reference changed during this run.');
      let plan: Plan | undefined;
      if (session.localDigest) {
        try {
          const source = await readFile(session.manifestPath + '.local', 'utf8');
          if (hash(source) !== session.localDigest) throw new Error();
          plan = JSON.parse(source);
        } catch {
          throw new Error('Cannot read the original local input selection for this attempt.');
        }
      }
      const before = plan && (await readLocal(plan));
      const stop = observeContext(context, {
        manifest,
        url: session.url,
        stylesheets: session.stylesheets,
      });
      try {
        await use();
      } finally {
        const evidence = await stop();
        if (plan) evidence.local = await finishLocal(plan, before);
        const { runId, taskId, manifestDigest: pin, inputs, reference } = session;
        Object.assign(evidence, {
          runId,
          taskId,
          manifestDigest: pin,
          inputs,
          reference,
          retry: testInfo.retry,
          attemptId: attemptId(
            session,
            testInfo.testId,
            testInfo.project.name,
            testInfo.repeatEachIndex,
            testInfo.retry,
            testInfo.config.shard,
          ),
        });
        await testInfo.attach('playwright-worktree.json', {
          body: Buffer.from(JSON.stringify(evidence, null, 2)),
          contentType: 'application/json',
        });
        if (evidence.status !== 'verified') {
          const detail = '[playwright-worktree] ' + message(evidence);
          if (session.mode === 'strict') throw new Error(detail);
          console.warn(detail);
        }
      }
    },
    { auto: true },
  ],
});
