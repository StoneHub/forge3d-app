import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildCaptureEnv,
  resolveCaptureConfig,
  verifyScreenshotPng,
} from './capture-release-screenshots.mjs';

function makePngHeader(width, height) {
  const buf = Buffer.alloc(32);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

test('resolveCaptureConfig defaults to headless mode and honors overrides', () => {
  const defaults = resolveCaptureConfig({ argv: [], env: {}, platform: 'darwin' });
  assert.equal(defaults.headless, true);
  assert.equal(defaults.timeoutMs, 240000);
  assert.equal(defaults.forceRosetta, false);
  assert.ok(defaults.outputPath.endsWith(path.join('docs', 'screenshots', 'release', 'forge3d-showcase-darwin.png')));

  assert.equal(resolveCaptureConfig({ argv: ['--headed'], env: {} }).headless, false);
  assert.equal(resolveCaptureConfig({ argv: [], env: { FORGE3D_HEADLESS: '0' } }).headless, false);
  assert.equal(resolveCaptureConfig({ argv: ['--headless'], env: { FORGE3D_HEADLESS: '0' } }).headless, true);
  assert.equal(resolveCaptureConfig({ argv: ['--timeout-ms=45000', '--force-rosetta'], env: {} }).timeoutMs, 45000);
  assert.equal(resolveCaptureConfig({ argv: ['--force-rosetta'], env: {} }).forceRosetta, true);
});

test('buildCaptureEnv isolates userData, enables headless mode, and strips ELECTRON_RUN_AS_NODE', () => {
  const env = buildCaptureEnv({
    baseEnv: { ELECTRON_RUN_AS_NODE: '1', PATH: '/usr/bin' },
    platform: 'linux',
    scadPath: '/repo/showcase.scad',
    outputPath: '/repo/out.png',
    userDataRoot: '/tmp/isolated-profile',
    headless: true,
    forceRosetta: true,
  });

  assert.equal('ELECTRON_RUN_AS_NODE' in env, false);
  assert.equal(env.FORGE3D_RELEASE_SCREENSHOT, '1');
  assert.equal(env.FORGE3D_RELEASE_SCREENSHOT_SCAD, '/repo/showcase.scad');
  assert.equal(env.FORGE3D_RELEASE_SCREENSHOT_OUTPUT, '/repo/out.png');
  assert.equal(env.FORGE3D_SCREENSHOT_USER_DATA, '/tmp/isolated-profile');
  assert.equal(env.FORGE3D_HEADLESS, '1');
  assert.equal(env.ELECTRON_DISABLE_SANDBOX, '1');
  assert.equal(env.FORGE3D_OPENSCAD_ARCH, 'x86_64');
});

test('verifyScreenshotPng accepts valid PNGs and rejects missing, corrupt, or tiny files', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forge3d-png-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  await assert.rejects(
    verifyScreenshotPng(path.join(dir, 'missing.png')),
    /was not created/,
  );

  const emptyFile = path.join(dir, 'empty.png');
  await fs.writeFile(emptyFile, Buffer.alloc(0));
  await assert.rejects(verifyScreenshotPng(emptyFile), /empty or truncated/);

  const notPng = path.join(dir, 'text.png');
  await fs.writeFile(notPng, 'not actually a png file at all');
  await assert.rejects(verifyScreenshotPng(notPng), /valid PNG header/);

  const tinyPng = path.join(dir, 'tiny.png');
  await fs.writeFile(tinyPng, makePngHeader(32, 32));
  await assert.rejects(verifyScreenshotPng(tinyPng), /below minimum/);

  const validPng = path.join(dir, 'valid.png');
  await fs.writeFile(validPng, makePngHeader(1400, 900));
  const result = await verifyScreenshotPng(validPng);
  assert.deepEqual(result, { bytes: 32, width: 1400, height: 900 });
});

test('main process isolates userData and fails fast on renderer/load errors in release screenshot mode', async () => {
  const mainSource = await fs.readFile(new URL('../electron/main.mjs', import.meta.url), 'utf8');
  const forgeSource = await fs.readFile(new URL('../src/Forge3D.jsx', import.meta.url), 'utf8');

  assert.match(mainSource, /FORGE3D_SCREENSHOT_USER_DATA/);
  assert.match(mainSource, /did-fail-load/);
  assert.match(mainSource, /render-process-gone/);
  assert.match(mainSource, /image\.isEmpty\(\)/);
  assert.match(forgeSource, /if \(!ok\) \{\s*throw new Error\(`OpenSCAD render failed/);
});
