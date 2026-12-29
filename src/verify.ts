import { digest, inspectDocument, isId, validateManifest, type Manifest } from './manifest.js';

export type Status = 'verified' | 'mismatch' | 'unverified';
export const guidance = {
  WRONG_ORIGIN: 'Use the preview origin from this run. Check absolute URLs and redirects.',
  WRONG_BUILD: 'Serve the correct build output and check the selected branch.',
  HTML_CHANGED: 'Check the served HTML against the original artifact, including HTML rewrites.',
  MISSING_MARKER: 'Build the page with the Vite integration. Check login pages and HTML rewrites.',
  UNKNOWN_SCRIPT: 'Check the base path and use JavaScript from the expected build.',
  SCRIPT_CHANGED: 'The received script differs from the build. Check the asset directory and caches.',
  MISSING_SCRIPT: 'Wait for the page to load. Check script requests, blocking and service workers.',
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
export interface Evidence {
  schema: 1;
  buildId: string;
  status: Status;
  documents: number;
  scripts: number;
  externalScripts: number;
  issues: Issue[];
}
export interface Target {
  manifest: Manifest;
  url: string;
}
export interface VerifyOptions extends Target {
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
  'WRONG_ORIGIN',
  'WRONG_BUILD',
  'HTML_CHANGED',
  'SCRIPT_CHANGED',
  'UNKNOWN_SCRIPT',
]);
type PageKey = object;
interface Visit {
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
  constructor({ manifest, url }: Target) {
    this.manifest = validateManifest(manifest);
    this.origin = targetURL(url).origin;
    this.result = {
      schema: 1,
      buildId: manifest.id,
      status: 'verified',
      documents: 0,
      scripts: 0,
      externalScripts: 0,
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
    const visit = { required: new Set<string>(), received: new Set<string>() };
    this.current.set(key, visit);
    this.visits.push(visit);
    return visit;
  }
  async document(key: PageKey, address: string, read: () => Promise<Uint8Array>): Promise<string[]> {
    const visit = this.newVisit(key);
    this.result.documents++;
    try {
      const url = targetURL(address);
      if (url.origin !== this.origin || localPath(url, this.manifest.base) === undefined) {
        this.issue('WRONG_ORIGIN');
        return [];
      }
      const bytes = await read();
      const { ids, scripts, base } = inspectDocument(bytes);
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
      const urls = new Set<string>();
      for (const src of scripts) {
        const script = new URL(src, base === undefined ? url : new URL(base, url));
        if (script.origin !== this.origin) continue;
        const path = localPath(script, this.manifest.base);
        if (!path || !this.paths.has(path)) {
          this.issue('UNKNOWN_SCRIPT');
          continue;
        }
        visit.required.add(path);
        script.hash = '';
        urls.add(script.href);
      }
      return [...urls];
    } catch {
      this.issue('UNREADABLE');
      return [];
    }
  }
  async script(key: PageKey, address: string, read: () => Promise<Uint8Array>) {
    try {
      const url = targetURL(address);
      if (url.origin !== this.origin) {
        this.result.externalScripts++;
        return;
      }
      this.result.scripts++;
      const path = localPath(url, this.manifest.base);
      const n = path ? this.paths.get(path) : undefined;
      if (n === undefined || !path) {
        this.issue('UNKNOWN_SCRIPT');
        return;
      }
      const visit = this.current.get(key);
      const bytes = await read();
      visit?.received.add(path);
      if (digest(bytes) !== this.manifest.files[n]!.sha256) this.issue('SCRIPT_CHANGED', n);
    } catch {
      this.issue('UNREADABLE');
    }
  }
  finish() {
    if (!this.result.documents) this.issue('NO_DOCUMENT');
    for (const visit of this.visits)
      for (const path of visit.required)
        if (!visit.received.has(path)) this.issue('MISSING_SCRIPT', this.paths.get(path));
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
export async function verify({ manifest, url, timeout = 15000 }: VerifyOptions): Promise<Evidence> {
  const monitor = new Monitor({ manifest, url });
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
  const scripts = await monitor.document(page, url, () => read(url));
  await Promise.all(scripts.map((src) => monitor.script(page, src, () => read(src))));
  return monitor.finish();
}
