import { extname } from 'node:path';

// Types commonly emitted by a static frontend build. The fallback stays binary.
const types = new Map<string, string>();
for (const [extensions, mime] of Object.entries({
  'html htm': 'text/html; charset=utf-8',
  'js mjs cjs': 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  'json map': 'application/json',
  webmanifest: 'application/manifest+json',
  'txt text': 'text/plain; charset=utf-8',
  xml: 'application/xml',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  'jpg jpeg': 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  avif: 'image/avif',
  apng: 'image/apng',
  jxl: 'image/jxl',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  eot: 'application/vnd.ms-fontobject',
  wasm: 'application/wasm',
  pdf: 'application/pdf',
  'mp4 m4v': 'video/mp4',
  webm: 'video/webm',
  ogv: 'video/ogg',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  'ogg oga': 'audio/ogg',
  wav: 'audio/wav',
  vtt: 'text/vtt',
  csv: 'text/csv',
  zip: 'application/zip',
  glb: 'model/gltf-binary',
  gltf: 'model/gltf+json',
}))
  for (const extension of extensions.split(' ')) types.set('.' + extension, mime);

export function contentType(path: string) {
  return types.get(extname(path).toLowerCase()) ?? 'application/octet-stream';
}
