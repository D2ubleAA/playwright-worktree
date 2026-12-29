#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { buildWorktree } from './build.js';
import { demo } from './demo.js';
import { doctor } from './doctor.js';
import { readManifest } from './manifest.js';
import { run } from './run.js';
import { message, verify } from './verify.js';

const version = '__PWT_VERSION__';
const usage = `playwright-worktree ${version}
Verify the build your browser actually loaded.

  playwright-worktree demo [--browser] [--json]
  playwright-worktree doctor [--root DIR] [--config FILE] [--json] [--fail-on-risk]
  playwright-worktree build --out-dir DIR --manifest FILE [--root DIR] [--vite-config FILE]
  playwright-worktree verify --url URL --manifest FILE [--timeout MS] [--stylesheets] [--json]
  playwright-worktree run [options] [-- Playwright test arguments]

Run options
  --root DIR           Vite project root, defaults to the current directory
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
  const options: Record<string, string[]> = {
    doctor: ['root', 'config', 'json', 'fail-on-risk'],
    demo: ['browser', 'json'],
    build: ['root', 'out-dir', 'manifest', 'vite-config'],
    verify: ['stylesheets', 'url', 'manifest', 'timeout', 'json'],
    run: [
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
            type: ['stylesheets', 'browser', 'json', 'fail-on-risk'].includes(k) ? 'boolean' : 'string',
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
  const viteConfig = string('vite-config');
  const timeout = number('timeout', 2147483647, 1) ?? 15000;
  if (command === 'demo') {
    const result = await demo(!!values.browser);
    if (values.json) json(result);
    else
      console.log(
        'Checkout demo (' +
          result.engine +
          ')\n\n' +
          result.steps.join('\n') +
          '\n\nAll five controls behaved as expected.',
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
      root,
      viteConfig,
      outDir: requireOption('out-dir'),
      manifestPath: requireOption('manifest'),
    });
    console.log(
      'Built ' + m.id + ' · ' + m.files.length + ' files. Keep the manifest separate from the preview.',
    );
    return 0;
  }
  if (command === 'verify') {
    const report = await verify({
      stylesheets: values.stylesheets === true,
      url: requireOption('url'),
      manifest: await readManifest(requireOption('manifest')),
      timeout,
    });
    if (values.json) json(report);
    else console.log('Preflight ' + report.status + ' · ' + report.buildId + '\n' + message(report));
    return report.status === 'verified' ? 0 : 2;
  }
  const mode = string('mode') ?? 'strict';
  if (mode !== 'strict' && mode !== 'warn') throw new Error('Choose --mode strict or --mode warn.');
  return run({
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
