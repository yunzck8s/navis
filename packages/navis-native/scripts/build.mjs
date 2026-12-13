import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveCargoConfig } from './toolchain.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');

const isDebug = process.argv.includes('--debug');
const profile = isDebug ? 'debug' : 'release';

const { cargoArgsPrefix, triple, artifactName } = resolveCargoConfig();
const cargoArgs = [...cargoArgsPrefix, 'build'];
if (!isDebug) {
  cargoArgs.push('--release');
}

console.log(`[navis-native] Building (${profile}, ${triple}): cargo ${cargoArgs.join(' ')}`);

const res = spawnSync('cargo', cargoArgs, {
  cwd: pkgRoot,
  stdio: 'inherit',
});

if (res.error) {
  console.error(`[navis-native] Failed to invoke cargo: ${res.error.message}`);
  process.exit(1);
}
if (res.status !== 0) {
  process.exit(res.status ?? 1);
}

const builtLib = path.join(pkgRoot, 'target', profile, artifactName);
if (!fs.existsSync(builtLib)) {
  console.error(`[navis-native] Expected compiled library at ${builtLib}, but it was not found.`);
  process.exit(1);
}

const outNode = path.join(pkgRoot, `navis-native.${triple}.node`);
fs.copyFileSync(builtLib, outNode);

const sizeKb = (fs.statSync(outNode).size / 1024).toFixed(1);
console.log(`[navis-native] Wrote ${path.basename(outNode)} (${sizeKb} KiB)`);
