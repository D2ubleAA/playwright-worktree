/** Read identity and executable script references from static Vite HTML.
 * Never execute scripts or fetch resources while inspecting a document.
 */
export const marker = 'playwright-worktree';

const named: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  colon: ':',
  sol: '/',
  period: '.',
  quest: '?',
  equals: '=',
  num: '#',
  lowbar: '_',
};
function decode(text: string) {
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z][a-z0-9]+);/gi, (full, key: string) => {
    if (key[0] !== '#') return Object.hasOwn(named, key) ? named[key]! : full;
    const hex = key[1]?.toLowerCase() === 'x';
    const value = Number.parseInt(key.slice(hex ? 2 : 1), hex ? 16 : 10);
    return value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : '\uFFFD';
  });
}

const rawText = new Set([
  'script',
  'style',
  'title',
  'textarea',
  'noscript',
  'iframe',
  'noembed',
  'noframes',
  'xmp',
]);
const scriptType = /^(?:module|(?:text|application)\/(?:java|ecma)script|)$/i;
const whitespace = /[\t\n\f\r ]/;
export function inspectDocument(body: Uint8Array) {
  const html = Buffer.from(body.buffer, body.byteOffset, body.byteLength).toString('utf8');
  const ids: string[] = [];
  const scripts: string[] = [];
  const stylesheets: string[] = [];
  let base: string | undefined;
  let templates = 0;
  let cursor = 0;
  const skipSpace = () => {
    while (cursor < html.length && whitespace.test(html[cursor]!)) cursor++;
  };
  function skipTo(delimiter: string) {
    const end = html.indexOf(delimiter, cursor);
    if (end < 0) throw new Error('Unterminated HTML construct.');
    cursor = end + delimiter.length;
  }
  while (cursor < html.length) {
    const start = html.indexOf('<', cursor);
    if (start < 0) break;
    cursor = start + 1;
    if (html.startsWith('!--', cursor)) {
      cursor += 3;
      skipTo('-->');
      continue;
    }
    if (html[cursor] === '!' || html[cursor] === '?') {
      skipTo('>');
      continue;
    }
    const closing = html[cursor] === '/';
    if (closing) cursor++;
    if (cursor >= html.length || !/[A-Za-z]/.test(html[cursor]!)) continue;
    const nameStart = cursor;
    while (cursor < html.length && !/[\s/>]/.test(html[cursor]!)) cursor++;
    const tag = html.slice(nameStart, cursor).toLowerCase();
    const attrs = new Map<string, string>();
    // Quoted values may contain '>' or tag-shaped strings. Only the first copy of
    // an attribute participates, matching the browser's handling of duplicates.
    for (;;) {
      skipSpace();
      if (cursor >= html.length) throw new Error('Unterminated HTML tag.');
      if (html[cursor] === '>') {
        cursor++;
        break;
      }
      if (html[cursor] === '/') {
        cursor++;
        continue;
      }
      const attrStart = cursor++;
      while (cursor < html.length && !/[\s=/>]/.test(html[cursor]!)) cursor++;
      const name = html.slice(attrStart, cursor).toLowerCase();
      skipSpace();
      let value = '';
      if (html[cursor] === '=') {
        cursor++;
        skipSpace();
        const quote = html[cursor];
        if (quote === '"' || quote === "'") {
          const begin = ++cursor;
          skipTo(quote);
          value = html.slice(begin, cursor - 1);
        } else {
          const begin = cursor;
          while (cursor < html.length && !/[\s>]/.test(html[cursor]!)) cursor++;
          value = html.slice(begin, cursor);
        }
      }
      if (!attrs.has(name)) attrs.set(name, decode(value));
    }
    if (tag === 'template') templates = Math.max(0, templates + (closing ? -1 : 1));
    if (closing) continue;
    if (!templates) {
      if (tag === 'meta' && attrs.get('name') === marker) ids.push(attrs.get('content') ?? '');
      if (tag === 'base') base ??= attrs.get('href');
      if (tag === 'link' && !attrs.has('disabled')) {
        const rel = (attrs.get('rel') ?? '').toLowerCase().split(/\s+/);
        const href = attrs.get('href');
        if (href && rel.includes('stylesheet') && !rel.includes('alternate')) stylesheets.push(href);
      }
      const src = attrs.get('src');
      if (
        tag === 'script' &&
        src !== undefined &&
        !attrs.has('nomodule') &&
        scriptType.test((attrs.get('type') ?? '').trim())
      )
        scripts.push(src);
    }
    if (rawText.has(tag)) {
      const end = new RegExp('</' + tag + '(?=[\\s/>])', 'ig');
      end.lastIndex = cursor;
      const match = end.exec(html);
      if (!match) throw new Error('Missing closing tag in static HTML.');
      cursor = match.index;
    }
  }
  return { ids, scripts, stylesheets, base };
}
