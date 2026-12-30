import type { Comparison } from './expect.js';
import { hash } from './inputs.js';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Runtime extends Comparison {
  taskId: string;
  runId: string;
  expectationDigest: string | null;
  url: string;
  manifestPath: string;
  reportDir: string;
  buildId: string;
  mode: 'strict' | 'warn';
  stylesheets?: boolean;
  /** Digest of a transient, private local input recipe for worker fixtures. */
  localDigest?: string;
}
export function attemptId(
  session: Runtime,
  test: string,
  project: string,
  repeat: number,
  retry: number,
  shard?: { current: number; total: number } | null,
) {
  return hash([
    session.runId,
    session.taskId,
    session.expectationDigest,
    session.buildId,
    session.manifestDigest,
    session.inputs,
    session.reference,
    ...(session.localDigest ? [session.localDigest] : []),
    test,
    project,
    repeat,
    retry,
    shard?.current,
    shard?.total,
  ]);
}
export function runtime(): Runtime | undefined {
  const raw = process.env.PLAYWRIGHT_WORKTREE_SESSION;
  if (!raw) return;
  return JSON.parse(raw) as Runtime;
}
type Entry = [string, Record<string, unknown>?];
interface Config {
  use?: Record<string, unknown>;
  reporter?: string | Entry[];
  projects?: { use?: Record<string, unknown> }[];
}

/** Wrap a final Playwright configuration. Outside the CLI this is a no-op. */
export function withWorktree<T extends object>(config: T): T {
  const session = runtime();
  if (!session) return config;
  const { url, reportDir } = session;
  const { use, projects, reporter } = config as Config;
  const entries: Entry[] = typeof reporter === 'string' ? [[reporter]] : (reporter ?? [['list']]);
  const reporters = entries.map(([name, settings]) => {
    const folder = name === 'html' ? 'html' : name === 'blob' ? 'blob' : null;
    if (folder)
      return [
        name,
        {
          ...settings,
          outputFolder: join(reportDir, folder),
          ...(name === 'html'
            ? { open: 'never' }
            : { outputDir: join(reportDir, folder), outputFile: undefined }),
        },
      ];
    if (name === 'junit' || name === 'json')
      return [
        name,
        { ...settings, outputFile: join(reportDir, name === 'junit' ? 'junit.xml' : 'report.json') },
      ];
    return settings ? [name, settings] : [name];
  });
  const override = { baseURL: url, serviceWorkers: 'block' };
  return {
    ...config,
    webServer: undefined,
    outputDir: join(reportDir, 'results'),
    use: { ...use, ...override },
    ...(projects
      ? {
          projects: projects.map((project) => ({
            ...project,
            outputDir: join(reportDir, 'results'),
            use: { ...project.use, ...override },
          })),
        }
      : {}),
    reporter: [...reporters, [fileURLToPath(new URL('./reporter.js', import.meta.url))]],
  };
}
