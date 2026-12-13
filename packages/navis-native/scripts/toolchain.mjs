import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

function hasMsvcToolchain() {
  if (process.platform !== 'win32') {
    return false;
  }
  const whereLink = spawnSync('where', ['link.exe'], { stdio: 'ignore' });
  if (whereLink.status === 0) {
    return true;
  }

  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const vswhere = path.join(pf86, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  if (fs.existsSync(vswhere)) {
    const probe = spawnSync(
      vswhere,
      [
        '-products',
        '*',
        '-latest',
        '-requires',
        'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
        '-property',
        'installationPath',
      ],
      { encoding: 'utf8' }
    );
    if (probe.status === 0 && probe.stdout.trim().length > 0) {
      return true;
    }
  }
  return false;
}

function hasInstalledRustupToolchain(name) {
  const res = spawnSync('rustup', ['toolchain', 'list'], { encoding: 'utf8' });
  if (res.status !== 0) {
    return false;
  }
  return res.stdout
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/)[0])
    .some((tc) => tc === name);
}

function isMuslLinux() {
  if (process.platform !== 'linux') {
    return false;
  }
  try {
    const report = process.report?.getReport?.();
    if (typeof report?.header?.glibcVersionRuntime === 'string') {
      return report.header.glibcVersionRuntime.length === 0;
    }
  } catch {
    // ignore
  }
  return fs.existsSync('/lib/ld-musl-x86_64.so.1') || fs.existsSync('/lib/ld-musl-aarch64.so.1');
}

export function resolveCargoConfig() {
  const forced = process.env.NAVIS_NATIVE_TOOLCHAIN;

  if (process.platform === 'win32') {
    const gnuToolchain = process.arch === 'ia32'
      ? 'stable-i686-pc-windows-gnu'
      : 'stable-x86_64-pc-windows-gnu';
    const useGnu = forced === 'gnu' || (forced !== 'msvc' && !hasMsvcToolchain());

    if (useGnu && hasInstalledRustupToolchain(gnuToolchain)) {
      return {
        cargoArgsPrefix: [`+${gnuToolchain}`],
        triple: `win32-${process.arch}-gnu`,
        artifactName: 'navis_native.dll',
        abi: 'gnu',
      };
    }

    return {
      cargoArgsPrefix: [],
      triple: `win32-${process.arch}-msvc`,
      artifactName: 'navis_native.dll',
      abi: 'msvc',
    };
  }

  if (process.platform === 'darwin') {
    return {
      cargoArgsPrefix: [],
      triple: `darwin-${process.arch}`,
      artifactName: 'libnavis_native.dylib',
      abi: 'darwin',
    };
  }

  if (process.platform === 'linux') {
    const abi = isMuslLinux() ? 'musl' : 'gnu';
    return {
      cargoArgsPrefix: [],
      triple: `linux-${process.arch}-${abi}`,
      artifactName: 'libnavis_native.so',
      abi,
    };
  }

  return {
    cargoArgsPrefix: [],
    triple: `${process.platform}-${process.arch}`,
    artifactName: 'libnavis_native.so',
    abi: 'unknown',
  };
}
