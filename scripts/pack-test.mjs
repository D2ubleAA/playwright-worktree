import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const temp = mkdtempSync(join(tmpdir(), 'worktree npm consumer '));
const env = { ...process.env, npm_config_update_notifier: 'false' };
delete env.NO_COLOR;
const node = (args, cwd = temp) =>
  execFileSync(process.execPath, args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 180000,
    env,
  });
const npm = (args, cwd) => node([process.env.npm_execpath, ...args], cwd);
const write = (name, body) => writeFileSync(join(temp, name), body);
const install = (...deps) =>
  npm([
    'install',
    '--no-fund',
    '--no-audit',
    '--ignore-scripts',
    '--prefer-offline',
    '--save-dev',
    ...deps,
  ]);
try {
  const [pack] = JSON.parse(
    npm(['pack', '--json', '--ignore-scripts', '--pack-destination', temp], root),
  );
  assert.equal(pack.name, pkg.name);
  assert.equal(pack.version, pkg.version);
  for (const file of pack.files) {
    assert.match(
      file.path,
      /^(dist\/[^/]+\.(?:js|d\.ts)|docs\/[a-zA-Z0-9-]+\.md|examples\/checkout\/[a-zA-Z0-9.-]+|package\.json|README\.md|CHANGELOG\.md|LICENSE)$/,
    );
  }
  for (const name of [
    'dist/cli.js',
    'dist/index.d.ts',
    'dist/test.js',
    'dist/vite.js',
    'dist/reporter.js',
    'README.md',
    'LICENSE',
  ])
    assert.ok(
      pack.files.some((f) => f.path === name),
      name,
    );
  const tarball = join(temp, pack.filename);
  write(
    'package.json',
    JSON.stringify({
      name: 'standalone-worktree-consumer',
      private: true,
      scripts: { pwt: 'playwright-worktree' },
    }),
  );
  install(tarball);
  const lock = JSON.parse(readFileSync(join(temp, 'package-lock.json'), 'utf8'));
  assert.deepEqual(
    Object.keys(lock.packages).sort(),
    ['', 'node_modules/playwright-worktree'],
    'Installing the package alone must not pull any other packages',
  );
  assert.deepEqual(pkg.dependencies ?? {}, {});
  assert.deepEqual(pkg.optionalDependencies ?? {}, {});
  assert.deepEqual(pkg.bundledDependencies ?? [], []);
  assert.equal(existsSync(join(temp, 'node_modules', '@playwright', 'test')), false);
  assert.equal(existsSync(join(temp, 'node_modules', 'vite')), false);
  const run = (...args) => npm(['run', '--silent', 'pwt', '--', ...args]);
  assert.equal(run('--version').trim(), pkg.version);
  assert.equal(JSON.parse(run('demo', '--json')).steps.length, 5);
  assert.equal(JSON.parse(run('demo', '--inputs', '--json')).steps.length, 7);
  write('generated.js', 'export default 42');
  run('snapshot', '--output', 'private.json', '--input', 'generated.js', '--portable');
  assert.ok(!readFileSync(join(temp, 'private.json'), 'utf8').includes('generated.js'));
  node([
    '--input-type=module',
    '-e',
    "import {verifyReceipt,readExpectation} from 'playwright-worktree';if(verifyReceipt({}) || !(await readExpectation('private.json')).inputs)process.exit(1)",
  ]);
  assert.equal(JSON.parse(run('doctor', '--json')).findings[0].code, 'NO_CONFIG');
  node([
    '--input-type=module',
    '-e',
    "import {verify} from 'playwright-worktree'; if(typeof verify!=='function')process.exit(1)",
  ]);
  node(['-e', "if(typeof require('playwright-worktree').verify!=='function')process.exit(1)"]);
  console.log(
    'Zero runtime dependencies confirmed. Tarball and peer-free CLI passed. Packed bytes: ' + pack.size,
  );
  install(
    ...['@playwright/test', 'typescript', '@types/node', 'vite'].map(
      (d) => d + '@' + pkg.devDependencies[d],
    ),
  );
  const consumer = join(temp, 'node_modules', 'playwright-worktree');
  for (const name of ['index.html', 'main.js', 'receipt.js', 'playwright.config.ts', 'checkout.spec.ts'])
    write(name, readFileSync(join(consumer, 'examples', 'checkout', name)));
  write(
    'vite.config.mts',
    `import {defineConfig} from 'vite';
 import {worktreePlugin} from 'playwright-worktree/vite';
 export default defineConfig({plugins:[worktreePlugin()]});`,
  );
  write(
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: {
        module: 'NodeNext',
        target: 'ES2023',
        strict: true,
        types: ['node'],
        noEmit: true,
      },
      include: ['*.ts', '*.mts'],
    }),
  );
  write(
    'agent.ts',
    `import {snapshot,verifyReceipt,withLocalInputs,type Receipt, type Expectation} from 'playwright-worktree';
  export async function accept(value:Receipt) {
   const expect:Expectation=await snapshot({inputs:{files:['main.js']},portable:true});
   const {local}=await withLocalInputs({expect,inputs:{files:['main.js']}},()=>42);
   return local.status==='match' && verifyReceipt(value,{expect,requireLocalInputs:true,localEachAttempt:true});
  }`,
  );
  node(['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json']);
  assert.match(run('run', '--', '--project=chromium'), /Browser verified/);
  write(
    'package.json',
    JSON.stringify({ ...JSON.parse(readFileSync(join(temp, 'package.json'), 'utf8')), type: 'module' }),
  );
  node(['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json']);
  run('snapshot', '--input', 'main.js', '--input', 'receipt.js', '--output', 'pin.json');
  const output = run(
    'run',
    '--expect',
    'pin.json',
    '--require-local-inputs',
    '--local-each-attempt',
    '--',
    '--project=chromium',
  );
  assert.match(output, /Browser verified/);
  const rec = join('.playwright-worktree', output.match(/Run ([a-f0-9-]{36})/)[1], 'receipt.json');
  assert.equal(
    JSON.parse(
      run(
        'receipt',
        '--file',
        rec,
        '--expect',
        'pin.json',
        '--require-local-inputs',
        '--local-each-attempt',
        '--json',
      ),
    ).ok,
    true,
  );
  console.log(
    'Clean install passed in CommonJS and ESM projects, including types, Vite, Playwright and Chromium.',
  );
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
