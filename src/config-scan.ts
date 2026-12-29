// Static inspection only. Keep source locations, never import or evaluate a config.
// Complex values remain expressions so doctor can ask for a manual review.
type Token = {
  kind: 'word' | 'quoted' | 'expression' | 'symbol';
  value: string;
  line: number;
  mate?: number;
};

export interface Property {
  key: string;
  line: number;
  literal?: string;
  expression?: string;
}

const pairs: Record<string, string> = { '{': '}', '(': ')', '[': ']' };
const escapes: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', v: '\v', f: '\f' };
function scan(text: string) {
  let i = 0,
    line = 1;
  function advance() {
    if (text[i] === '\n') line++;
    return text[i++]!;
  }
  function quoted(depth: number): Token {
    const start = line;
    const quote = advance();
    let value = '',
      dynamic = false;
    while (i < text.length) {
      const ch = advance();
      if (ch === quote) return { kind: dynamic ? 'expression' : 'quoted', value, line: start };
      if (ch === '\\') {
        const escaped = advance();
        if (escaped === 'x' || escaped === 'u') dynamic = true;
        if (escaped !== '\n') value += escapes[escaped] ?? escaped;
      } else if (ch === '$' && quote === '`' && text[i] === '{') {
        advance();
        tokens(depth + 1);
        dynamic = true;
      } else if (ch === '\n' && quote !== '`') break;
      else value += ch;
    }
    throw new Error('Unterminated configuration string.');
  }
  function skipRegex() {
    advance();
    let inClass = false;
    while (i < text.length) {
      const ch = advance();
      if (ch === '\n') break;
      if (ch === '\\') advance();
      else if (ch === '[') inClass = true;
      else if (ch === ']') inClass = false;
      else if (ch === '/' && !inClass) {
        while (i < text.length && /[a-z]/i.test(text[i]!)) i++;
        return;
      }
    }
    throw new Error('Unterminated regular expression.');
  }
  function tokens(depth: number): Token[] {
    if (depth > 32) throw new Error('Deeply nested configuration string.');
    const result: Token[] = [];
    const opens: number[] = [];
    while (i < text.length) {
      const c = text[i]!;
      if (/\s/.test(c)) {
        advance();
        continue;
      }
      if (text.startsWith('//', i) || (i === 0 && text.startsWith('#!'))) {
        while (i < text.length && text[i] !== '\n') i++;
        continue;
      }
      if (text.startsWith('/*', i)) {
        i += 2;
        while (i < text.length && !text.startsWith('*/', i)) advance();
        if (i >= text.length) throw new Error('Unterminated block comment.');
        i += 2;
        continue;
      }
      const previous = result.at(-1);
      if (
        c === '/' &&
        (!previous || ['=', ':', '(', '[', ',', '!', 'return', '?', ';', '>'].includes(previous.value))
      ) {
        skipRegex();
        result.push({ kind: 'expression', value: '', line });
      } else if (c === '"' || c === "'" || c === '`') {
        result.push(quoted(depth));
      } else if (/[\w$]/.test(c)) {
        const start = i++;
        while (i < text.length && /[\w$]/.test(text[i]!)) i++;
        result.push({ kind: 'word', value: text.slice(start, i), line });
      } else {
        advance();
        if (Object.hasOwn(pairs, c)) opens.push(result.length);
        if (['}', ']', ')'].includes(c)) {
          const open = opens.pop();
          if (open === undefined && depth > 0 && c === '}') return result;
          if (open === undefined || pairs[result[open]!.value] !== c)
            throw new Error('Unbalanced delimiters.');
          result[open]!.mate = result.length;
        }
        result.push({ kind: 'symbol', value: c, line });
      }
    }
    if (opens.length || depth > 0) throw new Error('Incomplete configuration.');
    return result;
  }
  return tokens(0);
}

const fields = new Set(['webServer', 'command', 'url', 'port', 'reuseExistingServer', 'baseURL']);
export function inspectConfig(source: string) {
  const tokens = scan(source);
  const props: Property[] = [];
  let integrated = false;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.kind === 'word' && token.value === 'withWorktree' && tokens[i + 1]?.value === '(')
      integrated = true;
    if (!['word', 'quoted'].includes(token.kind) || !fields.has(token.value)) continue;
    const previous = tokens[i - 1];
    if (previous?.kind !== 'symbol' || !['{', ','].includes(previous.value)) continue;
    const separator = tokens[i + 1];
    if (separator?.kind !== 'symbol') continue;
    const prop: Property = { key: token.value, line: token.line };
    if ([',', '}'].includes(separator.value)) {
      props.push(prop);
      continue;
    }
    if (separator.value !== ':') continue;
    const first = tokens[i + 2];
    if (!first || (first.kind === 'symbol' && [',', '}'].includes(first.value)))
      throw new Error('Missing option value.');
    const next = tokens[i + 3];
    if (first.kind === 'quoted' && next?.kind === 'symbol' && [',', '}'].includes(next.value)) {
      prop.literal = first.value;
    } else {
      // Only a short, static expression can establish a known boolean or port.
      const parts: string[] = [];
      for (let j = i + 2; j < tokens.length && parts.length < 12; j++) {
        const part = tokens[j]!;
        if (part.kind === 'symbol' && [',', '}'].includes(part.value)) {
          prop.expression = parts.join('');
          break;
        }
        if (part.mate !== undefined || part.kind === 'quoted' || part.kind === 'expression') break;
        parts.push(part.value);
      }
    }
    props.push(prop);
  }
  return { integrated, props };
}
