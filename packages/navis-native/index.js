'use strict';

const fs = require('node:fs');
const path = require('node:path');

function isMuslLinux() {
  if (process.platform !== 'linux') {
    return false;
  }
  try {
    const report = process.report && typeof process.report.getReport === 'function'
      ? process.report.getReport()
      : null;
    const header = report && report.header;
    if (header && typeof header.glibcVersionRuntime === 'string') {
      return header.glibcVersionRuntime.length === 0;
    }
  } catch {
    // Fall through to ldd/filesystem probe.
  }
  try {
    return fs.existsSync('/lib/ld-musl-x86_64.so.1') || fs.existsSync('/lib/ld-musl-aarch64.so.1');
  } catch {
    return false;
  }
}

function getCandidateFilenames(platform, arch) {
  if (platform === 'win32') {
    if (arch === 'x64') {
      return [
        'navis-native.win32-x64-msvc.node',
        'navis-native.win32-x64-gnu.node',
        'navis-native.node',
      ];
    }
    if (arch === 'arm64') {
      return [
        'navis-native.win32-arm64-msvc.node',
        'navis-native.node',
      ];
    }
    if (arch === 'ia32') {
      return [
        'navis-native.win32-ia32-msvc.node',
        'navis-native.win32-ia32-gnu.node',
        'navis-native.node',
      ];
    }
  }

  if (platform === 'darwin') {
    if (arch === 'arm64') {
      return ['navis-native.darwin-arm64.node', 'navis-native.darwin-universal.node', 'navis-native.node'];
    }
    if (arch === 'x64') {
      return ['navis-native.darwin-x64.node', 'navis-native.darwin-universal.node', 'navis-native.node'];
    }
  }

  if (platform === 'linux') {
    const abiOrder = isMuslLinux() ? ['musl', 'gnu'] : ['gnu', 'musl'];
    return [
      ...abiOrder.map((abi) => `navis-native.linux-${arch}-${abi}.node`),
      'navis-native.node',
    ];
  }

  return [`navis-native.${platform}-${arch}.node`, 'navis-native.node'];
}

function loadNativeBinding() {
  const overridePath = process.env.NAVIS_NATIVE_BINARY_PATH;
  if (overridePath) {
    return require(path.resolve(overridePath));
  }

  const candidates = getCandidateFilenames(process.platform, process.arch);
  const searched = [];
  const loadErrors = [];

  for (const filename of candidates) {
    const fullPath = path.join(__dirname, filename);
    searched.push(fullPath);
    if (!fs.existsSync(fullPath)) {
      continue;
    }
    try {
      return require(fullPath);
    } catch (err) {
      loadErrors.push(`${filename}: ${err && err.message ? err.message : String(err)}`);
    }
  }

  const details = loadErrors.length > 0
    ? `Load errors:\n  - ${loadErrors.join('\n  - ')}`
    : `Searched:\n  - ${searched.join('\n  - ')}`;

  throw new Error(
    `Failed to load @navis/native addon for ${process.platform}-${process.arch}. ` +
      `Run "npm run build" in packages/navis-native to compile the native module.\n${details}`
  );
}

const nativeBinding = loadNativeBinding();

const {
  nativeInfo,
  validatePathWithinRoot,
  readSafeFile,
  writeSafeFile,
  safeDeleteFile,
  safeDeletePath,
  createProcessJob,
  terminateProcessJob,
  closeProcessJob,
  isProcessAlive,
  encryptSecret,
  decryptSecret,
  getSystemProxy,
  getTrustedRootCas,
} = nativeBinding;

module.exports = {
  launchWindowsUpdate: nativeBinding.launchWindowsUpdate,
  nativeInfo,
  validatePathWithinRoot,
  readSafeFile,
  writeSafeFile,
  safeDeleteFile,
  safeDeletePath,
  createProcessJob,
  terminateProcessJob,
  closeProcessJob,
  isProcessAlive,
  encryptSecret,
  decryptSecret,
  getSystemProxy,
  getTrustedRootCas,
};
