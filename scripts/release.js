// Builds release/vibereview-mcp.tgz: the app with its production dependencies, ready to run with node.
import { execSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = fileURLToPath(new URL('../release/', import.meta.url));
const stage = out + 'stage/';
const run = (command, cwd = root) => execSync(command, { cwd, stdio: 'inherit' });

run('node scripts/build.js');
rmSync(out, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
for (const file of ['package.json', 'package-lock.json', 'LICENSE', 'README.md', 'src', 'web', 'dist', 'demo']) {
  cpSync(root + file, stage + file, { recursive: true });
}
run('npm ci --omit=dev --ignore-scripts --no-audit --no-fund', stage);
run('tar -czf ../vibereview-mcp.tgz .', stage);
rmSync(stage, { recursive: true, force: true });
for (const file of ['install.sh', 'install.ps1']) cpSync(root + file, out + file);
console.log('Release files are in release/');
