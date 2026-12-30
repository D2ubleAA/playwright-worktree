import { localPlan, readLocal, finishLocal, type LocalCheck } from './local.js';
import type { InputOptions } from './inputs.js';
import { compareExpectation, failure, type Expectation, type Comparison } from './expect.js';
import { digest, inspectDocument, isId, validateManifest, type Manifest } from './manifest.js';

export type Status = 'verified' | 'mismatch' | 'unverified';
export const guidance = {
  LOCAL_INPUTS_MISMATCH: 'Check the selected checkout against the original task snapshot.',
  LOCAL_INPUTS_UNKNOWN: 'Check the local root, file selection and original input options.',
  LOCAL_INPUTS_UNSTABLE: 'The local inputs changed between observations. Retry with stable files.',
  REFERENCE_MISMATCH: 'Use the manifest pinned by the requesting task.',
  INPUTS_MISMATCH: 'Rebuild from the requested files and configuration.',
  INPUTS_UNKNOWN: 'Capture the same input selection independently before the build.',
  INPUTS_UNSTABLE: 'Finish generating inputs before the build and keep them stable.',
  WRONG_ATTEMPT: 'Use the original guard attachment from this run and retry.',
  WRONG_ORIGIN: 'Use the preview origin from this run. Check absolute URLs and redirects.',
  WRONG_BUILD: 'Serve the correct build output and check the selected branch.',
  HTML_CHANGED: 'Check the served HTML against the original artifact, including HTML rewrites.',
  MISSING_MARKER: 'Build the page with the Vite integration. Check login pages and HTML rewrites.',
  UNKNOWN_SCRIPT: 'Check the base path and use JavaScript from the expected build.',
  SCRIPT_CHANGED: 'The received script differs from the build. Check the asset directory and caches.',
  MISSING_SCRIPT: 'Wait for the page to load. Check script requests, blocking and service workers.',
  UNKNOWN_STYLESHEET: 'Check the base path and use stylesheets from the expected build.',
  STYLESHEET_CHANGED: 'The received stylesheet differs from the build. Check the CSS output and cache.',
  MISSING_STYLESHEET: 'Wait for linked stylesheets to load and check blocked CSS requests.',
  NO_DOCUMENT: 'Navigate to a page using the monitored browser context.',
  UNREADABLE: 'Check response status, redirects, network access and browser caching.',
  NO_FIXTURE: 'Import test from playwright-worktree/test in each browser spec.',
} as const;
export type Code = keyof typeof guidance;
export interface Issue {
  code: Code;
  action: string;
  resource?: number;
  observedId?: string;
}
export interface Evidence extends Partial<Comparison> {
  /** HTTP result before applying the optional local requirement. */
  preview?: Status | 'not-run';
  local?: LocalCheck;
  runId?: string;
  taskId?: string;
  attemptId?: string;
  retry?: number;
  schema: 1;
  buildId: string;
  status: Status;
  documents: number;
  scripts: number;
  externalScripts: number;
  stylesheets?: number;
  issues: Issue[];
}
export interface Target {
  manifest: Manifest;
  url: string;
  /** Also verify linked and observed first-party stylesheets. */
  stylesheets?: boolean;
}
export interface VerifyOptions extends Target {
  expect?: Expectation;
  requireInputs?: boolean;
  requireLocalInputs?: boolean;
  root?: string;
  inputs?: InputOptions;
  timeout?: number;
}

export function targetURL(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Provide an absolute HTTP or HTTPS URL.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('The preview requires an HTTP(S) URL without embedded credentials.');
  }
  return url;
}
export function localPath(url: URL, base: string) {
  try {
    if (url.pathname.startsWith(base)) return decodeURIComponent(url.pathname.slice(base.length));
  } catch {
    /* Treat malformed paths as unknown. */
  }
  return undefined;
}

const mismatches = new Set<Code>([
  'LOCAL_INPUTS_MISMATCH',
  'REFERENCE_MISMATCH',
  'INPUTS_MISMATCH',
  'WRONG_ORIGIN',
  'WRONG_BUILD',
  'HTML_CHANGED',
  'SCRIPT_CHANGED',
  'UNKNOWN_SCRIPT',
  'UNKNOWN_STYLESHEET',
  'STYLESHEET_CHANGED',
]);
type PageKey = object;
type Asset = { address: string; style: boolean };
interface Visit {
  requiredCSS: Set<string>;
  receivedCSS: Set<string>;
  required: Set<string>;
  received: Set<string>;
}

/** Bind script responses to their own top-level document, even across navigations. */
export class Monitor {
  readonly result: Evidence;
  readonly manifest: Manifest;
  readonly origin: string;
  readonly paths = new Map<string, number>();
  readonly documents = new Set<string>();
  private current = new Map<PageKey, Visit>();
  private visits: Visit[] = [];
  constructor({ manifest, url, stylesheets }: Target) {
    this.manifest = validateManifest(manifest);
    this.origin = targetURL(url).origin;
    this.result = {
      schema: 1,
      buildId: manifest.id,
      status: 'verified',
      documents: 0,
      scripts: 0,
      externalScripts: 0,
      ...(stylesheets ? { stylesheets: 0 } : {}),
      issues: [],
    };
    manifest.files.forEach((f, i) => {
      this.paths.set(f.path, i);
      if (f.path.endsWith('.html')) this.documents.add(f.sha256);
    });
  }
  issue(code: Code, resource?: number, id?: string) {
    if (mismatches.has(code)) this.result.status = 'mismatch';
    else if (this.result.status === 'verified') this.result.status = 'unverified';
    const list = this.result.issues;
    if (list.length < 30 && !list.some((i) => i.code === code && i.resource === resource))
      list.push({
        code,
        action: guidance[code],
        ...(resource === undefined ? {} : { resource }),
        ...(isId(id) ? { observedId: id } : {}),
      });
  }
  private newVisit(key: PageKey) {
    const visit = {
      requiredCSS: new Set<string>(),
      receivedCSS: new Set<string>(),
      required: new Set<string>(),
      received: new Set<string>(),
    };
    this.current.set(key, visit);
    this.visits.push(visit);
    return visit;
  }
  async document(key: PageKey, address: string, read: () => Promise<Uint8Array>): Promise<Asset[]> {
    const visit = this.newVisit(key);
    this.result.documents++;
    try {
      const url = targetURL(address);
      if (url.origin !== this.origin || localPath(url, this.manifest.base) === undefined) {
        this.issue('WRONG_ORIGIN');
        return [];
      }
      const bytes = await read();
      const { ids, scripts, stylesheets, base } = inspectDocument(bytes);
      if (ids.length !== 1 || !ids[0]) {
        this.issue('MISSING_MARKER');
        return [];
      }
      if (ids[0] !== this.manifest.id) {
        this.issue('WRONG_BUILD', undefined, ids[0]);
        return [];
      }
      if (!this.documents.has(digest(bytes))) {
        this.issue('HTML_CHANGED');
        return [];
      }
      const entries: Asset[] = [];
      const collect = (sources: string[], style: boolean) => {
        const seen = new Set<string>();
        for (const src of sources) {
          const asset = new URL(src, base === undefined ? url : new URL(base, url));
          if (asset.origin !== this.origin) continue;
          const path = localPath(asset, this.manifest.base);
          if (!path || !this.paths.has(path)) {
            this.issue(style ? 'UNKNOWN_STYLESHEET' : 'UNKNOWN_SCRIPT');
            continue;
          }
          (style ? visit.requiredCSS : visit.required).add(path);
          asset.hash = '';
          if (!seen.has(asset.href)) entries.push({ address: asset.href, style });
          seen.add(asset.href);
        }
      };
      collect(scripts, false);
      if (this.result.stylesheets !== undefined) collect(stylesheets, true);
      return entries;
    } catch {
      this.issue('UNREADABLE');
      return [];
    }
  }
  async script(key: PageKey, address: string, read: () => Promise<Uint8Array>) {
    return this.asset(key, address, read, false);
  }
  async asset(key: PageKey, address: string, read: () => Promise<Uint8Array>, style: boolean) {
    if (style && this.result.stylesheets === undefined) return;
    try {
      const url = targetURL(address);
      if (url.origin !== this.origin) {
        if (!style) this.result.externalScripts++;
        return;
      }
      if (style) this.result.stylesheets = (this.result.stylesheets ?? 0) + 1;
      else this.result.scripts++;
      const path = localPath(url, this.manifest.base);
      const n = path ? this.paths.get(path) : undefined;
      if (n === undefined || !path) {
        this.issue(style ? 'UNKNOWN_STYLESHEET' : 'UNKNOWN_SCRIPT');
        return;
      }
      const visit = this.current.get(key);
      const bytes = await read();
      if (visit) (style ? visit.receivedCSS : visit.received).add(path);
      if (digest(bytes) !== this.manifest.files[n]!.sha256)
        this.issue(style ? 'STYLESHEET_CHANGED' : 'SCRIPT_CHANGED', n);
    } catch {
      this.issue('UNREADABLE');
    }
  }
  finish() {
    if (!this.result.documents) this.issue('NO_DOCUMENT');
    for (const visit of this.visits) {
      for (const path of visit.requiredCSS)
        if (!visit.receivedCSS.has(path)) this.issue('MISSING_STYLESHEET', this.paths.get(path));
      for (const path of visit.required)
        if (!visit.received.has(path)) this.issue('MISSING_SCRIPT', this.paths.get(path));
    }
    return this.result;
  }
}

export function message(evidence: Evidence) {
  return evidence.issues
    .map(
      (i) =>
        i.code +
        (i.resource === undefined ? '' : ' [manifest file ' + i.resource + ']') +
        ' — ' +
        i.action,
    )
    .join('\n');
}

/** Check the target independent of Playwright. Never follow redirects or save response bodies. */
export async function verify({
  manifest,
  url,
  stylesheets,
  expect,
  requireInputs,
  requireLocalInputs,
  root,
  inputs,
  timeout = 15000,
}: VerifyOptions): Promise<Evidence> {
  const monitor = new Monitor({ manifest, url, stylesheets });
  if (!requireLocalInputs && (root !== undefined || inputs !== undefined))
    throw new Error('Set requireLocalInputs to check a local root or input selection.');
  const plan = requireLocalInputs ? localPlan(expect, root, inputs) : undefined;
  const before = plan && (await readLocal(plan));
  async function complete(preview?: Status) {
    if (plan) {
      const local = await finishLocal(plan, before);
      monitor.result.preview = preview ?? 'not-run';
      monitor.result.local = local;
      if (local.status !== 'match')
        monitor.issue(
          local.status === 'mismatch'
            ? 'LOCAL_INPUTS_MISMATCH'
            : local.status === 'unstable'
              ? 'LOCAL_INPUTS_UNSTABLE'
              : 'LOCAL_INPUTS_UNKNOWN',
        );
    }
    return monitor.result;
  }
  if (expect || requireInputs) {
    const comparison = compareExpectation(manifest, expect);
    Object.assign(monitor.result, comparison);
    const reason = failure(comparison, expect, requireInputs);
    if (reason) {
      monitor.issue(reason);
      return complete();
    }
  }
  const signal = AbortSignal.timeout(timeout);
  const read = async (address: string) => {
    const response = await fetch(address, { signal, redirect: 'manual', cache: 'no-store' });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Unexpected HTTP status.');
    }
    return new Uint8Array(await response.arrayBuffer());
  };
  const page = {};
  const assets = await monitor.document(page, url, () => read(url));
  await Promise.all(
    assets.map(({ address, style }) => monitor.asset(page, address, () => read(address), style)),
  );
  return complete(monitor.finish().status);
}
