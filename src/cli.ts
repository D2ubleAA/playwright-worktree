#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { snapshot, writeExpectation, readExpectation } from './expect.js';
import { verifyReceipt, validateReceipt } from './receipt.js';
import { parseArgs } from 'node:util';
import { buildWorktree } from './build.js';
import { demo } from './demo.js';
import { doctor } from './doctor.js';
import { readManifest } from './manifest.js';
import { localMessage } from './local.js';
import { run } from './run.js';
import { message, verify } from './verify.js';

const version = '__PWT_VERSION__';
const usage = `playwright-worktree ${version}
Verify the build your browser actually loaded.

  playwright-worktree snapshot --output FILE [--input PATH ...] [--manifest FILE] [--portable]
  playwright-worktree receipt --file FILE [--expect FILE] [--digest HEX] [--json]
  playwright-worktree demo [--inputs] [--browser] [--json]
  playwright-worktree doctor [--root DIR] [--config FILE] [--json] [--fail-on-risk]
  playwright-worktree build --out-dir DIR --manifest FILE [--root DIR] [--vite-config FILE]
  playwright-worktree verify --url URL --manifest FILE [--timeout MS] [--stylesheets] [--json]
  playwright-worktree run [options] [-- Playwright test arguments]

Input options (snapshot, build, fresh run, local checks)
  --input PATH         Repeat for each file relative to --root, after generation
  --git                Include HEAD. Requires an input file and Git
  --checkout           Include the local checkout location in the fingerprint
  --revision ID        Opaque configuration revision. Never pass a secret
  --portable           Omit relative file names from the snapshot (snapshot only)

Verification options (verify, run, receipt)
  --expect FILE        Use an independent snapshot from the requesting task
  --require-inputs     Require a build input match, even in warn mode
  --require-local-inputs  Also check the working files before and after verify or run
                         Require recorded local checks when validating a receipt
  --local-each-attempt    Check each Playwright attempt too (run or receipt)
  --task-id UUID       Correlate a snapshot, run or receipt with a job (not verify)

Run options
  --root DIR           Vite or local input root, defaults to the current directory
  --vite-config FILE   Vite config for a fresh local build
  --dir DIR            Serve existing output with --manifest FILE
  --url URL            Test an existing HTTP(S) preview with --manifest FILE
  --port NUMBER        Bind a specific local port, defaults to an OS-assigned port
  --report-dir DIR     Parent of per-run reports, defaults to .playwright-worktree
  --timeout MS         HTTP preflight timeout, defaults to 15000
  --stylesheets        Check linked and observed same-origin CSS
  --mode strict|warn   Block incomplete verification by default

Wrap your Playwright config in withWorktree() and import test from
playwright-worktree/test. Pass Playwright options after --, e.g.
  playwright-worktree run -- --project=chromium --workers=2`;

async function main(argv: string[]) {
  const [command, ...args] = argv;
  if (
    !command ||
    command === 'help' ||
    command === '--help' ||
    command === '-h' ||
    args[0] === '--help'
  ) {
    console.log(usage);
    return 0;
  }
  if (command === '--version' || command === '-v') {
    console.log(version);
    return 0;
  }
  const source = ['input', 'git', 'checkout', 'revision'];
  const check = ['expect', 'require-inputs', 'require-local-inputs'];
  const options: Record<string, string[]> = {
    snapshot: ['root', 'output', 'manifest', 'portable', 'task-id', ...source],
    receipt: ['local-each-attempt', 'file', 'task-id', 'digest', 'json', ...check],
    doctor: ['root', 'config', 'json', 'fail-on-risk'],
    demo: ['browser', 'json', 'inputs'],
    build: [...source, 'root', 'out-dir', 'manifest', 'vite-config'],
    verify: [...source, 'root', ...check, 'stylesheets', 'url', 'manifest', 'timeout', 'json'],
    run: [
      'local-each-attempt',
      ...source,
      ...check,
      'task-id',
      'stylesheets',
      'root',
      'dir',
      'url',
      'manifest',
      'port',
      'report-dir',
      'mode',
      'timeout',
      'vite-config',
    ],
  };
  if (!Object.hasOwn(options, command))
    throw new Error('Unknown command. Run playwright-worktree --help.');
  const divider = command === 'run' ? args.indexOf('--') : -1;
  let values: Record<string, unknown>;
  try {
    values = parseArgs({
      args: divider < 0 ? args : args.slice(0, divider),
      strict: true,
      allowPositionals: false,
      options: Object.fromEntries(
        options[command]!.map((k) => [
          k,
          {
            multiple: k === 'input',
            type: [
              'inputs',
              'git',
              'checkout',
              'portable',
              'require-inputs',
              'require-local-inputs',
              'local-each-attempt',
              'stylesheets',
              'browser',
              'json',
              'fail-on-risk',
            ].includes(k)
              ? 'boolean'
              : 'string',
          },
        ]),
      ),
    }).values;
  } catch {
    throw new Error('Invalid arguments. See --help and pass Playwright options after --.');
  }
  const string = (key: string) => {
    const value = values[key] as string | undefined;
    if (value !== undefined && !value.trim()) throw new Error('--' + key + ' cannot be empty.');
    return value;
  };
  const requireOption = (key: string) => {
    const value = string(key);
    if (value === undefined) throw new Error('Provide --' + key + '.');
    return value;
  };
  function number(name: string, max: number, min: number) {
    const value = string(name);
    if (value === undefined) return;
    if (!/^\d+$/.test(value) || Number(value) > max || Number(value) < min)
      throw new Error('--' + name + ' must be an integer between ' + min + ' and ' + max + '.');
    return Number(value);
  }
  const json = (data: unknown) => console.log(JSON.stringify(data, null, 2));
  const root = string('root');
  const pinFile = string('expect');
  const expect = pinFile ? await readExpectation(pinFile) : undefined;
  const requireInputs = values['require-inputs'] === true;
  const requireLocalInputs = values['require-local-inputs'] === true;
  const localEachAttempt = values['local-each-attempt'] === true;
  const taskId = string('task-id');
  if (command === 'receipt') {
    const file = requireOption('file');
    let record;
    try {
      record = validateReceipt(JSON.parse(await readFile(file, 'utf8')));
    } catch {
      throw new Error('Cannot read a valid worktree receipt.');
    }
    const ok = verifyReceipt(record, {
      expect,
      requireInputs,
      requireLocalInputs,
      localEachAttempt,
      taskId,
      receiptDigest: string('digest'),
    });
    if (values.json) json({ ok, receipt: record });
    else
      console.log(
        'Receipt ' +
          (ok ? 'passed' : 'rejected') +
          ' · tests ' +
          record.tests +
          ' · build ' +
          record.build +
          ' · inputs ' +
          record.inputs +
          (record.local ? ' · ' + localMessage(record.local) : '') +
          (record.localAttempts
            ? ' · matching attempts ' + record.localAttempts.match + '/' + record.attempts
            : ''),
      );
    return ok ? 0 : 2;
  }
  const fresh = command === 'run' && !values.manifest && !values.url && !values.dir;
  if (
    command === 'verify' &&
    !requireLocalInputs &&
    (root !== undefined || source.some((k) => values[k] !== undefined))
  )
    throw new Error('Use --require-local-inputs with --root or input options when verifying a preview.');
  if (requireLocalInputs && !expect?.inputs)
    throw new Error('Local checks require --expect with pinned inputs.');
  const recipe = fresh || requireLocalInputs ? expect?.selection : undefined;
  const files = (values.input as string[] | undefined) ?? recipe?.files;
  const revision = string('revision');
  if (!files && (revision !== undefined || values.git || values.checkout))
    throw new Error('Provide --input to select files.');
  if ((fresh || requireLocalInputs) && expect?.inputs && !files)
    throw new Error('Repeat --input for a portable snapshot.');
  const inputs = files
    ? {
        files,
        git: !!(values.git || recipe?.git),
        checkout: !!(values.checkout || recipe?.checkout),
        revision,
      }
    : undefined;
  if (command === 'snapshot') {
    if (!inputs && !values.manifest) throw new Error('Supply --input or --manifest to pin the task.');
    const output = requireOption('output');
    const manifest = values.manifest ? await readManifest(requireOption('manifest')) : undefined;
    const pin = await snapshot({ root, inputs, manifest, taskId, portable: values.portable === true });
    await writeExpectation(output, pin);
    console.log('Snapshot created for task ' + pin.taskId + '. Keep it separate from the build.');
    return 0;
  }
  const viteConfig = string('vite-config');
  const timeout = number('timeout', 2147483647, 1) ?? 15000;
  if (command === 'demo') {
    const result = await demo(!!values.browser, !!values.inputs);
    if (values.json) json(result);
    else
      console.log(
        'Checkout demo (' +
          result.engine +
          ')\n\n' +
          result.steps.join('\n') +
          '\n\nAll ' +
          result.steps.length +
          ' controls behaved as expected.',
      );
    return 0;
  }
  if (command === 'doctor') {
    const report = await doctor({ root, config: string('config') });
    if (values.json) json(report);
    else {
      console.log(
        'Static review · ' + (report.integrated ? 'withWorktree detected' : 'standalone configuration'),
      );
      if (!report.findings.length)
        console.log('No supported risk patterns found. Runtime identity remains unverified.');
      for (const f of report.findings)
        console.log(
          f.severity.toUpperCase() +
            ' ' +
            f.code +
            (f.line ? ' (line ' + f.line + ')' : '') +
            '\n  ' +
            f.description +
            '\n  ' +
            f.fix,
        );
    }
    return values['fail-on-risk'] && report.findings.some((f) => f.severity === 'risk') ? 2 : 0;
  }
  if (command === 'build') {
    const m = await buildWorktree({
      inputs,
      root,
      viteConfig,
      outDir: requireOption('out-dir'),
      manifestPath: requireOption('manifest'),
    });
    if (m.inputs && 'unstable' in m.inputs)
      console.warn('[playwright-worktree] INPUTS_UNSTABLE. Regenerate the build with stable inputs.');
    console.log(
      'Built ' + m.id + ' · ' + m.files.length + ' files. Keep the manifest separate from the preview.',
    );
    return 0;
  }
  if (command === 'verify') {
    const report = await verify({
      root,
      inputs,
      requireLocalInputs,
      expect,
      requireInputs,
      stylesheets: values.stylesheets === true,
      url: requireOption('url'),
      manifest: await readManifest(requireOption('manifest')),
      timeout,
    });
    if (values.json) json(report);
    else
      console.log(
        'Preflight ' +
          (report.preview ?? report.status) +
          ' · ' +
          report.buildId +
          (report.reference ? ' · reference ' + report.reference + ' · inputs ' + report.inputs : '') +
          (report.local ? ' · ' + localMessage(report.local) : '') +
          '\n' +
          message(report),
      );
    return report.status === 'verified' ? 0 : 2;
  }
  const mode = string('mode') ?? 'strict';
  if (mode !== 'strict' && mode !== 'warn') throw new Error('Choose --mode strict or --mode warn.');
  return run({
    requireLocalInputs,
    localEachAttempt,
    inputs,
    expect,
    requireInputs,
    taskId,
    stylesheets: values.stylesheets === true,
    root,
    viteConfig,
    mode,
    timeout,
    url: string('url'),
    dir: string('dir'),
    manifest: string('manifest'),
    reportDir: string('report-dir'),
    port: number('port', 65535, 0),
    args: divider < 0 ? [] : args.slice(divider + 1),
  });
}

main(process.argv.slice(2))
  .then((exit) => {
    process.exitCode = exit;
  })
  .catch((err) => {
    console.error('[playwright-worktree] ' + (err instanceof Error ? err.message : 'Command failed.'));
    process.exitCode = 2;
  });
