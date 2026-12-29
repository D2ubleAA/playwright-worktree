import { createServer } from 'node:http';
import { readFile, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { contentType } from './content-type.js';
import { within, validateManifest, type Manifest } from './manifest.js';
import { localPath } from './verify.js';

export interface PreviewOptions {
  dir: string;
  manifest: Manifest;
  port?: number;
}
export interface Preview {
  url: string;
  close(): Promise<void>;
}

/** Bind once, on loopback. A preview never adopts or terminates another server. */
export async function startPreview({ dir, manifest, port = 0 }: PreviewOptions): Promise<Preview> {
  const root = await realpath(dir);
  const files = new Set(validateManifest(manifest).files.map((f) => f.path));
  const server = createServer(async (req, res) => {
    const end = (code: number) => {
      res.writeHead(code);
      res.end();
    };
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') return end(405);
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      let path = localPath(url, manifest.base);
      if (path === undefined) return end(404);
      if (path.endsWith('/') || path === '') path += 'index.html';
      if (!files.has(path) && req.headers.accept?.includes('text/html')) path = 'index.html';
      if (!files.has(path)) return end(404);
      const file = await realpath(resolve(root, path));
      if (!within(root, file)) return end(404);
      const bytes = await readFile(file);
      res.writeHead(200, {
        'Content-Type': contentType(path),
        'Content-Length': bytes.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(req.method === 'HEAD' ? undefined : bytes);
    } catch {
      end(404);
    }
  });
  await new Promise<void>((ok, fail) => {
    server.once('error', (error: NodeJS.ErrnoException) => {
      fail(
        error.code === 'EADDRINUSE'
          ? new Error('Port ' + port + ' is occupied. Omit --port for an isolated preview.')
          : error,
      );
    });
    server.listen({ host: '127.0.0.1', port, exclusive: true }, ok);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not bind the preview.');
  return {
    url: 'http://127.0.0.1:' + address.port + manifest.base,
    close: () =>
      new Promise<void>((ok) => {
        server.close(() => ok());
        server.closeAllConnections();
      }),
  };
}
