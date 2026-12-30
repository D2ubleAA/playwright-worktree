import { execFileSync } from 'node:child_process';
import { minifySync } from 'vite';
import { chmodSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
process.chdir(fileURLToPath(new URL('../', import.meta.url)));
rmSync('dist', { recursive: true, force: true });
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json'], {
  stdio: 'inherit',
});
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
// Compress only our own emitted files. Preserve module boundaries, type declarations,
// the CLI shebang and the destructured parameter names that Playwright inspects.
let bytes = 0;
for (const file of readdirSync('dist').filter((name) => name.endsWith('.js'))) {
  const path = 'dist/' + file;
  const source = readFileSync(path, 'utf8');
  const result = minifySync(
    file,
    file === 'cli.js' ? source.replace('__PWT_VERSION__', version) : source,
    { mangle: file !== 'test.js' },
  );
  if (
    result.errors.length ||
    !result.code ||
    (file === 'cli.js' && !result.code.startsWith('#!/usr/bin/env node'))
  )
    throw new Error('Failed to emit ' + file);
  const code = result.code.trimEnd() + '\n';
  bytes += Buffer.byteLength(code);
  writeFileSync(path, code);
}
console.log('JavaScript bytes across all modules: ' + bytes);
chmodSync('dist/cli.js', 0o755);
