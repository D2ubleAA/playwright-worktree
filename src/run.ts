import { spawn, execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { localPlan, readLocal, finishLocal, localMessage, emptyCounts } from './local.js';
import { buildTracked, resolvePeer } from './build.js';
import type { Runtime } from './config.js';
import { readManifest, uuid } from './manifest.js';
import { startPreview, type Preview } from './server.js';
import { guidance, message, targetURL, verify, type Code, type Status } from './verify.js';
import { checkReport, type Summary } from './reporter.js';
import { compareExpectation, failure, type Expectation, type Comparison } from './expect.js';
import { hash, type Fingerprint, type InputOptions } from './inputs.js';
import { expectationDigest, receipt } from './receipt.js';
import { isId } from './manifest.js';

interface RunOptions {
  inputs?: InputOptions;
  expect?: Expectation;
  taskId?: string;
  requireInputs?: boolean;
  requireLocalInputs?: boolean;
  localEachAttempt?: boolean;
  dir?: string;
  url?: string;
  root?: string;
  manifest?: string;
  port?: number;
  reportDir?: string;
  mode: 'strict' | 'warn';
  stylesheets?: boolean;
  timeout: number;
  viteConfig?: string;
  args: string[];
}

function launch(session: Runtime, args: string[], signal: AbortSignal) {
  signal.throwIfAborted();
  const cli = resolvePeer('@playwright/test/cli');
  const dir = session.reportDir;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PLAYWRIGHT_WORKTREE_SESSION: JSON.stringify(session),
    PLAYWRIGHT_TEST_BASE_URL: session.url,
    PLAYWRIGHT_HTML_OPEN: 'never',
    PLAYWRIGHT_HTML_OUTPUT_DIR: join(dir, 'html'),
    PLAYWRIGHT_BLOB_OUTPUT_DIR: join(dir, 'blob'),
    PLAYWRIGHT_BLOB_OUTPUT_FILE: join(dir, 'blob', 'report.zip'),
    PLAYWRIGHT_JSON_OUTPUT_FILE: join(dir, 'report.json'),
    PLAYWRIGHT_JUNIT_OUTPUT_FILE: join(dir, 'junit.xml'),
  };
  if (env.NO_COLOR !== undefined) delete env.FORCE_COLOR;
  return new Promise<number>((ok, fail) => {
    const windows = process.platform === 'win32';
    const child = spawn(process.execPath, [cli, 'test', ...args, '--output', join(dir, 'results')], {
      env,
      stdio: 'inherit',
      windowsHide: true,
      detached: !windows,
    });
    let timer: NodeJS.Timeout | undefined;
    const stop = () => {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
      if (windows) {
        execFile(
          'taskkill.exe',
          ['/pid', String(child.pid), '/T', '/F'],
          { windowsHide: true },
          (err) => {
            if (err) child.kill();
          },
        );
      } else {
        const send = (sig: NodeJS.Signals) => {
          try {
            if (child.pid) process.kill(-child.pid, sig);
          } catch {
            /* Already exited. */
          }
        };
        send('SIGTERM');
        timer = setTimeout(() => send('SIGKILL'), 5000);
      }
    };
    signal.addEventListener('abort', stop, { once: true });
    child.once('error', fail);
    child.once('close', (code) => {
      signal.removeEventListener('abort', stop);
      clearTimeout(timer);
      ok(code ?? 1);
    });
  });
}

export async function run(options: RunOptions) {
  const { dir, url, root, manifest, port, mode, args, timeout, viteConfig } = options;
  if (
    (dir && url) ||
    (url && port !== undefined) ||
    Boolean(dir || url) !== Boolean(manifest) ||
    ((dir || url) && (viteConfig || (!options.requireLocalInputs && (root || options.inputs))))
  )
    throw new Error('Choose a fresh Vite build, --dir with --manifest, or --url with --manifest.');
  if (
    args.some((a) =>
      /^--(?:output|reporter|list|ui|ui-host|ui-port|last-failed|only-changed|merge-reports)(?:=|$)/.test(
        a,
      ),
    )
  )
    throw new Error(
      'Run requires a complete reporter session. Set reporters in withWorktree and use --report-dir for output.',
    );
  const id = uuid();
  const pin = options.expect;
  const taskId = options.taskId ?? pin?.taskId ?? id;
  if (!isId(taskId) || (pin && taskId !== pin.taskId))
    throw new Error('Invalid or different task UUID.');
  if (options.localEachAttempt && !options.requireLocalInputs)
    throw new Error('Use --local-each-attempt with --require-local-inputs.');
  const plan = options.requireLocalInputs ? localPlan(pin, root, options.inputs) : undefined;
  const requireInputs = !!(options.requireInputs || plan);
  let before: Fingerprint | undefined;
  const binding = pin ? expectationDigest(pin) : null;
  let comparison: Comparison | undefined;
  let started = false;
  const reportDir = resolve(options.reportDir ?? '.playwright-worktree', id);
  await mkdir(reportDir, { recursive: true });
  const save = (file: string, obj: unknown) =>
    writeFile(join(reportDir, file), JSON.stringify(obj, null, 2) + '\n');
  const temp = await mkdtemp(join(tmpdir(), 'playwright-worktree-'));
  const manifestPath = join(temp, 'expected.json');
  const output = dir ? resolve(dir) : join(temp, 'dist');
  let preview: Preview | undefined;
  let preflight: Status | undefined;
  let browser: Summary | undefined;
  let buildId: string | undefined;
  let exit = 2;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  console.log('[playwright-worktree] Run ' + id);
  const execute = async () => {
    if (plan && manifest) before = await readLocal(plan);
    const expected = manifest
      ? await readManifest(manifest)
      : await buildTracked(
          { root, viteConfig, outDir: output, manifestPath, inputs: plan?.inputs ?? options.inputs },
          plan
            ? (first) => {
                before = first;
              }
            : undefined,
        );
    buildId = expected.id;
    comparison = compareExpectation(expected, pin);
    const reason = failure(comparison, pin, requireInputs);
    console.log(
      '[playwright-worktree] Reference ' + comparison.reference + ' · inputs ' + comparison.inputs,
    );
    if (reason) {
      console.error('[playwright-worktree] ' + reason + ' — ' + guidance[reason]);
      if (mode === 'strict' || (requireInputs && comparison.inputs !== 'match')) return exit;
    }
    if (manifest) await writeFile(manifestPath, JSON.stringify(expected), { flag: 'wx' });
    controller.signal.throwIfAborted();
    if (!url) preview = await startPreview({ dir: output, manifest: expected, port });
    const address = targetURL(url ?? preview!.url);
    console.log(
      '[playwright-worktree] Expected ' +
        buildId +
        (preview ? ' on port ' + address.port : ' on the supplied preview'),
    );
    const check = await verify({
      url: address.href,
      manifest: expected,
      timeout,
      stylesheets: options.stylesheets,
    });
    preflight = check.status;
    await save('preflight.json', { ...check, ...comparison });
    if (check.status !== 'verified') {
      console.error('[playwright-worktree] Preflight ' + check.status + '\n' + message(check));
      if (mode === 'strict') return exit;
    }
    let localDigest: string | undefined;
    if (plan && options.localEachAttempt) {
      const privatePlan = JSON.stringify(plan);
      await writeFile(manifestPath + '.local', privatePlan, { flag: 'wx', mode: 0o600 });
      localDigest = hash(privatePlan);
    }
    const session: Runtime = {
      localDigest,
      url: address.href,
      manifestPath,
      reportDir,
      buildId,
      mode,
      stylesheets: options.stylesheets,
      runId: id,
      taskId,
      expectationDigest: binding,
      ...comparison,
    };
    started = true;
    const testExit = await launch(session, args, controller.signal);
    try {
      browser = checkReport(
        JSON.parse(await readFile(join(reportDir, 'browser.json'), 'utf8')),
        session,
      );
    } catch {
      throw new Error(
        'Browser report missing. Wrap your final Playwright configuration in withWorktree() and keep its reporters.',
      );
    }
    console.log(
      '[playwright-worktree] Browser ' +
        browser.status +
        ' · ' +
        browser.documents +
        ' documents · ' +
        browser.scripts +
        ' scripts · ' +
        (options.stylesheets ? String(browser.stylesheets ?? 0) + ' stylesheets · ' : '') +
        browser.attempts +
        ' attempts',
    );
    for (const code of Object.keys(browser.issues) as Code[])
      console.error(code + ' — ' + guidance[code]);
    return mode === 'strict' && browser.status !== 'verified' ? 2 : testExit;
  };
  try {
    exit = await execute();
  } finally {
    try {
      await preview?.close();
      await rm(temp, { force: true, recursive: true, maxRetries: 3 });
    } finally {
      process.off('SIGINT', cancel);
      process.off('SIGTERM', cancel);
      const local = plan ? await finishLocal(plan, before) : undefined;
      const localAttempts = options.localEachAttempt ? (browser?.localAttempts ?? emptyCounts()) : null;
      if (local) {
        console.log('[playwright-worktree] ' + localMessage(local));
        if (localAttempts)
          console.log(
            '[playwright-worktree] Local attempts · ' +
              localAttempts.match +
              ' matched · ' +
              localAttempts.mismatch +
              ' differed · ' +
              localAttempts.unstable +
              ' changed · ' +
              localAttempts.unknown +
              ' unknown',
          );
        const failed =
          local.status !== 'match' ||
          (localAttempts && (!browser?.attempts || localAttempts.match !== browser.attempts));
        if (failed && exit === 0) exit = 2;
      }
      const record = receipt({
        schema: local ? 2 : 1,
        ...(local ? { local, localAttempts } : {}),
        runId: id,
        taskId,
        buildId: buildId ?? null,
        mode,
        expectationDigest: binding,
        manifestDigest: comparison?.manifestDigest ?? null,
        inputs: comparison?.inputs ?? 'unknown',
        reference: comparison?.reference ?? 'unknown',
        inputsRequired: !!(requireInputs || pin?.inputs),
        preflight: preflight ?? 'not-run',
        browser: browser?.status ?? 'not-run',
        tests: browser?.tests ?? (started ? 'unknown' : 'not-run'),
        attempts: browser?.attempts ?? 0,
        reportDigest: browser?.reportDigest ?? null,
        exit,
      });
      await save('receipt.json', record);
      await save('summary.json', {
        ...comparison,
        taskId,
        receiptDigest: record.receiptDigest,
        schema: record.schema,
        ...(local ? { local, localAttempts } : {}),
        runId: id,
        buildId,
        mode,
        preflight,
        browser: browser?.status,
        exit,
      });
      console.log(
        '[playwright-worktree] Evidence ' +
          (options.reportDir ? 'in the selected report directory/' : '.playwright-worktree/') +
          id +
          '/',
      );
    }
  }
  return exit;
}
