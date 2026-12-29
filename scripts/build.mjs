import { execFileSync } from 'node:child_process';
import { chmodSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
process.chdir(fileURLToPath(new URL('../', import.meta.url)));
rmSync('dist', { recursive: true, force: true });
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json'], {
  stdio: 'inherit',
});
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const cli = readFileSync('dist/cli.js', 'utf8').replace('__PWT_VERSION__', version);
writeFileSync('dist/cli.js', cli);
chmodSync('dist/cli.js', 0o755);
