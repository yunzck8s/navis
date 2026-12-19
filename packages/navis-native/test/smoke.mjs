import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const native = require('../index.js');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function run() {
  console.log('[smoke] Loaded @navis/native exports:', Object.keys(native).sort().join(', '));

  // 1. nativeInfo()
  const info = native.nativeInfo();
  console.log('[smoke] nativeInfo():', info);
  assert.equal(typeof info.version, 'string');
  assert.ok(info.version.length > 0);
  assert.equal(typeof info.platform, 'string');
  assert.equal(typeof info.arch, 'string');
  assert.ok(Array.isArray(info.capabilities));
  assert.ok(info.capabilities.includes('safe_fs'));
  if (process.platform === 'win32') {
    assert.equal(typeof native.launchWindowsUpdate, 'function');
    for (const invalid of ['relative.exe', 'C:\\other\\file.exe', 'C:\\desktop-updates\\file.cmd']) {
      assert.throws(() => native.launchWindowsUpdate(invalid), /Invalid update path/);
    }
    assert.ok(info.capabilities.includes('process_job'));
    assert.ok(info.capabilities.includes('dpapi_credentials'));
    assert.ok(info.capabilities.includes('wininet_proxy'));
    assert.ok(info.capabilities.includes('cryptoapi_root_cas'));
  } else if (process.platform === 'darwin') {
    assert.ok(info.capabilities.includes('keychain_credentials'));
  }

  // 2. safe_fs: validatePathWithinRoot, writeSafeFile, readSafeFile, safeDeletePath
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'navis-native-smoke-'));
  const root = path.join(tmpBase, 'workspace');
  const outside = path.join(tmpBase, 'outside');
  const sibling = path.join(tmpBase, 'workspace2');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.mkdirSync(sibling, { recursive: true });
  const outsideSecret = path.join(outside, 'secret.txt');
  fs.writeFileSync(outsideSecret, 'top-secret-outside');
  fs.writeFileSync(path.join(sibling, 'collide.txt'), 'prefix-collision');

  try {
    // Write + read round-trip
    const payload = Buffer.from('hello from node v24 @navis/native\n', 'utf8');
    const writtenPath = native.writeSafeFile(root, 'nested/greeting.txt', payload, false);
    assert.ok(writtenPath.toLowerCase().endsWith('greeting.txt'));

    // allowOverwrite = false must reject overwriting an existing file
    assert.throws(
      () => native.writeSafeFile(root, 'nested/greeting.txt', Buffer.from('blocked'), false),
      /open file for safe write|exists|failed/i
    );

    // allowOverwrite = true succeeds
    const payload2 = Buffer.from('updated payload 0123456789', 'utf8');
    native.writeSafeFile(root, 'nested/greeting.txt', payload2, true);

    const readBack = native.readSafeFile(root, 'nested/greeting.txt', 1024);
    assert.ok(Buffer.isBuffer(readBack));
    assert.deepEqual(readBack, payload2);

    // maxBytes enforced
    assert.throws(
      () => native.readSafeFile(root, 'nested/greeting.txt', 5),
      /exceeds max_bytes/i
    );

    // validatePathWithinRoot accepts existing & non-existing in-root paths
    const validatedExisting = native.validatePathWithinRoot(root, 'nested/greeting.txt');
    assert.ok(validatedExisting.toLowerCase().endsWith('greeting.txt'));
    const validatedFuture = native.validatePathWithinRoot(root, 'future/subdir/output.json');
    assert.ok(validatedFuture.toLowerCase().endsWith('output.json'));

    // Rejects `..` traversal & prefix-collision sibling
    assert.throws(() => native.validatePathWithinRoot(root, '../outside/secret.txt'));
    assert.throws(() => native.validatePathWithinRoot(root, path.join(sibling, 'collide.txt')));
    assert.throws(() => native.readSafeFile(root, '../outside/secret.txt'));
    assert.throws(() => native.writeSafeFile(root, '../outside/pwn.txt', Buffer.from('x'), true));
    assert.throws(() => native.safeDeletePath(root, '../outside/secret.txt'));

    // Refuses deleting root itself
    assert.throws(() => native.safeDeletePath(root, '.'));
    assert.throws(() => native.safeDeletePath(root, ''));

    // Windows NTFS junction escape & read-only delete test
    if (process.platform === 'win32') {
      const junction = path.join(root, 'escape_junction');
      const mk = spawnSync('cmd', ['/C', 'mklink', '/J', junction, outside], { encoding: 'utf8' });
      assert.equal(mk.status, 0, `mklink /J failed: ${mk.stderr}`);

      assert.throws(() => native.validatePathWithinRoot(root, 'escape_junction/secret.txt'));
      assert.throws(() => native.validatePathWithinRoot(root, 'escape_junction/new.txt'));
      assert.throws(() => native.readSafeFile(root, 'escape_junction/secret.txt'));
      assert.throws(() =>
        native.writeSafeFile(root, 'escape_junction/pwned.txt', Buffer.from('evil'), true)
      );
      assert.equal(fs.existsSync(path.join(outside, 'pwned.txt')), false);
      assert.throws(() => native.safeDeletePath(root, 'escape_junction/secret.txt'));
      assert.throws(() => native.safeDeletePath(root, 'escape_junction'));
      assert.equal(fs.existsSync(outsideSecret), true);

      // Remove junction cleanly before directory cleanup
      fs.rmdirSync(junction);

      // Read-only attribute stripping on delete
      const roFile = path.join(root, 'nested', 'readonly.txt');
      fs.writeFileSync(roFile, 'locked');
      fs.chmodSync(roFile, 0o444);
      assert.equal(native.safeDeletePath(root, 'nested/readonly.txt'), true);
      assert.equal(fs.existsSync(roFile), false);
    }

    // Normal delete & missing delete
    assert.throws(() => native.safeDeleteFile(root, 'nested'));
    assert.equal(native.safeDeleteFile(root, 'nested/missing.txt'), false);
    assert.equal(native.safeDeletePath(root, 'nested/missing.txt'), false);
    assert.equal(native.safeDeletePath(root, 'nested/greeting.txt'), true);
    assert.equal(fs.existsSync(path.join(root, 'nested', 'greeting.txt')), false);
    console.log('[smoke] safe_fs checks passed');
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }

  // 3. process_job: isProcessAlive, createProcessJob, terminateProcessJob, closeProcessJob
  assert.equal(native.isProcessAlive(process.pid), true);
  assert.equal(native.isProcessAlive(0), false);
  assert.equal(native.closeProcessJob('does-not-exist'), false);
  assert.equal(native.terminateProcessJob('does-not-exist', 1), false);

  if (process.platform === 'win32') {
    const child = spawn('ping', ['-n', '60', '127.0.0.1'], { stdio: 'ignore' });
    assert.ok(typeof child.pid === 'number' && child.pid > 0);
    assert.equal(native.isProcessAlive(child.pid), true);

    const exitPromise = new Promise((resolve) => {
      child.once('exit', (code) => resolve(code));
    });

    const jobId = native.createProcessJob(child.pid, true);
    assert.equal(typeof jobId, 'string');
    assert.ok(jobId.startsWith(`job-${child.pid}-`));

    assert.equal(native.terminateProcessJob(jobId, 77), true);
    const exitCode = await Promise.race([
      exitPromise,
      sleep(5000).then(() => 'TIMEOUT'),
    ]);
    assert.equal(exitCode, 77);
    assert.equal(native.isProcessAlive(child.pid), false);
    assert.equal(native.closeProcessJob(jobId), true);
    assert.equal(native.closeProcessJob(jobId), false);

    // Also verify killOnClose=true terminates child when job handle is closed.
    const child2 = spawn('ping', ['-n', '60', '127.0.0.1'], { stdio: 'ignore' });
    assert.ok(typeof child2.pid === 'number' && child2.pid > 0);
    const exit2Promise = new Promise((resolve) => {
      child2.once('exit', (code) => resolve(code));
    });
    const jobId2 = native.createProcessJob(child2.pid, true);
    assert.equal(native.closeProcessJob(jobId2), true);
    const exit2 = await Promise.race([
      exit2Promise,
      sleep(5000).then(() => 'TIMEOUT'),
    ]);
    assert.notEqual(exit2, 'TIMEOUT');
    assert.equal(native.isProcessAlive(child2.pid), false);
    console.log('[smoke] process_job checks passed (jobId=%s, killOnCloseJob=%s)', jobId, jobId2);
  }

  // 4. credentials: encryptSecret, decryptSecret
  if (process.platform === 'win32' || process.platform === 'darwin') {
    const secrets = [
      '',
      'navis-os-cred-smoke-secret-token-9876543210',
      '中文秘密-🔐-newline\nvalue',
    ];
    for (const secret of secrets) {
      const cipher = native.encryptSecret(secret);
      assert.equal(typeof cipher, 'string');
      assert.ok(cipher.length > 0);
      if (secret.length > 0) {
        assert.notEqual(cipher, secret);
      }
      assert.equal(native.decryptSecret(cipher), secret);
    }
    assert.throws(() => native.decryptSecret('***invalid-base64***'));
    console.log(`[smoke] ${process.platform === 'win32' ? 'DPAPI' : 'macOS Keychain'} credentials checks passed`);
  }

  // 5. system_net: getSystemProxy, getTrustedRootCas
  const proxy = native.getSystemProxy();
  assert.equal(typeof proxy.enabled, 'boolean');
  if (proxy.server !== undefined) assert.equal(typeof proxy.server, 'string');
  if (proxy.bypass !== undefined) assert.equal(typeof proxy.bypass, 'string');
  if (proxy.pacUrl !== undefined) assert.equal(typeof proxy.pacUrl, 'string');
  console.log('[smoke] getSystemProxy():', proxy);

  const cas = native.getTrustedRootCas();
  assert.ok(Array.isArray(cas));
  if (process.platform === 'win32') {
    assert.ok(cas.length > 0, 'expected >0 Windows ROOT CA certificates');
    for (const pem of cas) {
      assert.ok(pem.startsWith('-----BEGIN CERTIFICATE-----\n'));
      assert.ok(pem.endsWith('-----END CERTIFICATE-----\n'));
    }
  }
  console.log(`[smoke] getTrustedRootCas(): enumerated ${cas.length} PEM root CAs`);
  console.log('[smoke] ALL CHECKS PASSED!');
}

run().catch((err) => {
  console.error('[smoke] FAILED:', err);
  process.exit(1);
});
