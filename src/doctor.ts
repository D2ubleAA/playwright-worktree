import { inspectConfig, type Property } from './config-scan.js';
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';

export interface Finding {
  code: string;
  severity: 'risk' | 'review';
  line?: number;
  description: string;
  fix: string;
}
export interface Diagnosis {
  schema: 1;
  integrated: boolean;
  findings: Finding[];
}
export interface DoctorOptions {
  root?: string;
  config?: string;
}

function expand(script: string, scripts: Record<string, string>, depth = 0): string {
  if (depth > 4 || script.length > 16000) return '';
  let remaining = 12;
  return script
    .replace(
      /\b(?:npm\s+run|pnpm(?:\s+run)?|yarn(?:\s+run)?|bun\s+run)\s+([\w:.-]+)/g,
      (match, key: string) =>
        --remaining >= 0 && Object.hasOwn(scripts, key) && typeof scripts[key] === 'string'
          ? expand(scripts[key], scripts, depth + 1).slice(0, 16000)
          : match,
    )
    .slice(0, 16000);
}

/** Parse only. Never import configuration or evaluate package scripts. */
export async function doctor({ root = process.cwd(), config }: DoctorOptions = {}): Promise<Diagnosis> {
  const result: Diagnosis = { schema: 1, integrated: false, findings: [] };
  const add = (
    code: string,
    description: string,
    fix: string,
    node?: Property,
    severity: Finding['severity'] = 'review',
  ) => {
    result.findings.push({
      code,
      severity,
      ...(node ? { line: node.line } : {}),
      description,
      fix,
    });
  };
  let file = config;
  if (!file) {
    for (const ext of ['ts', 'js', 'mts', 'mjs', 'cts', 'cjs']) {
      const candidate = 'playwright.config.' + ext;
      if (
        await stat(resolve(root, candidate)).then(
          (s) => s.isFile(),
          () => false,
        )
      ) {
        file = candidate;
        break;
      }
    }
  }
  if (!file) {
    add(
      'NO_CONFIG',
      'No Playwright configuration was found.',
      'Pass --config and the path to your Playwright file.',
    );
    return result;
  }
  let scripts: Record<string, string> = {};
  try {
    const pkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
    if (pkg.scripts && typeof pkg.scripts === 'object') scripts = pkg.scripts;
  } catch {
    add(
      'NO_SCRIPTS',
      'Package scripts could not be inspected.',
      'Review the build and preview commands manually.',
    );
  }
  let props: Property[];
  try {
    const scan = inspectConfig(await readFile(resolve(root, file), 'utf8'));
    props = scan.props;
    result.integrated = scan.integrated;
  } catch {
    add(
      'UNREADABLE_CONFIG',
      'Cannot statically parse the configuration.',
      'Check file syntax and the selected --config path.',
    );
    return result;
  }
  const server = props.find((p) => p.key === 'webServer');
  for (const prop of props) {
    const { key, expression, literal } = prop;
    if (key === 'reuseExistingServer') {
      if (expression === 'false') continue;
      if (expression === 'true' || /^!(?:process\.env\.CI|isCI|CI)$/.test(expression ?? '')) {
        add(
          'SERVER_REUSE',
          'Local tests can attach to an existing server.',
          'Set reuseExistingServer to false or explicitly opt in after verifying the build.',
          prop,
          'risk',
        );
      } else
        add(
          'DYNAMIC_REUSE',
          'Server reuse depends on an expression.',
          'Check that reuse requires an explicit opt-in.',
          prop,
        );
    }
    if (
      server &&
      ((key === 'port' && Number(expression) > 0) ||
        (key === 'url' && /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d+/.test(literal ?? '')))
    ) {
      add(
        'FIXED_PORT',
        'A fixed local server address can collide across worktrees.',
        'Bind port 0 and pass the actual URL to Playwright.',
        prop,
      );
    }
    if (key === 'command' && server) {
      const command = literal;
      if (!command) {
        add(
          'DYNAMIC_COMMAND',
          'The preview command is computed.',
          'Check that the intended artifact is built before serving.',
          prop,
        );
        continue;
      }
      const expanded = expand(command, scripts);
      const preview = expanded.search(/\bvite\s+preview\b/);
      if (preview >= 0 && !/\bvite\s+build\b/.test(expanded.slice(0, preview))) {
        add(
          'STALE_PREVIEW',
          'A Vite preview has no visible preceding build in its command.',
          'Build once before preview, or verify a manifest from the build job.',
          prop,
          'risk',
        );
      }
    }
    if (key === 'baseURL') {
      const base = literal;
      if (!base)
        add(
          'DYNAMIC_URL',
          'The destination depends on runtime configuration.',
          'Verify the final URL and build identity for each environment.',
          prop,
        );
      else if (!server || !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/.test(base)) {
        add(
          'EXTERNAL_URL',
          'The target may be served outside the test run.',
          'Pass an independent manifest to run --url.',
          prop,
        );
      }
    }
  }
  if (server && !props.some((p) => p.key === 'command'))
    add(
      'DYNAMIC_SERVER',
      'The web server configuration could not be resolved.',
      'Review imported server options and commands.',
      server,
    );
  if (!server && !props.some((p) => p.key === 'baseURL') && !result.integrated)
    add(
      'UNKNOWN_TARGET',
      'No explicit destination was found.',
      'Review imported settings and absolute navigation URLs.',
    );
  return result;
}
