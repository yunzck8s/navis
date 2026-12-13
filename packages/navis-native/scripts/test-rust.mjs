import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveCargoConfig } from './toolchain.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');

const { cargoArgsPrefix, triple } = resolveCargoConfig();
const extraArgs = process.argv.slice(2);
const cargoArgs = [...cargoArgsPrefix, 'test', ...extraArgs];

console.log(`[navis-native] Running Rust tests (${triple}): cargo ${cargoArgs.join(' ')}`);

const res = spawnSync('cargo', cargoArgs, {
  cwd: pkgRoot,
  stdio: 'inherit',
});

if (res.error) {
  console.error(`[navis-native] Failed to invoke cargo: ${res.error.message}`);
  process.exit(1);
}
process.exit(res.status ?? 1);
