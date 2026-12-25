import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Assembly Project V1 end-to-end headless Electron proof (#6, #17)', {
  skip: process.env.FORGE3D_RUN_ELECTRON_TESTS !== '1' && 'opt in with FORGE3D_RUN_ELECTRON_TESTS=1',
  timeout: 180_000,
}, async () => {
  const { default: electron } = await import('electron');
  await fs.access(path.join(repo, 'dist', 'index.html'));

  const workRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'forge3d-assembly-v1-proof-')));
  const userDataDir = path.join(workRoot, 'isolated-userdata');
  const screenshotDir = process.env.FORGE3D_PROOF_SCREENSHOT_DIR || '';
  let child;

  try {
    const output = await new Promise((resolve, reject) => {
      const env = {
        ...process.env,
        FORGE3D_HEADLESS: '1',
        FORGE3D_USE_DIST: '1',
        FORGE3D_SKIP_START_PREVIEWS: '1',
        FORGE3D_USER_DATA: userDataDir,
        FORGE3D_PROOF_WORK_ROOT: workRoot,
        ...(screenshotDir ? { FORGE3D_PROOF_SCREENSHOT_DIR: screenshotDir } : {}),
      };
      delete env.ELECTRON_RUN_AS_NODE;

      child = spawn(electron, [path.join(repo, 'scripts/fixtures/assembly-v1-proof/electron.mjs')], {
        cwd: repo,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => { stdout += chunk; });
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      const deadline = setTimeout(() => {
        try { child.kill(); } catch {}
        reject(new Error(`Timed out waiting for headless Electron proof.\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
      }, 150_000);
      child.once('error', (error) => { clearTimeout(deadline); reject(error); });
      child.once('exit', (code, signal) => {
        clearTimeout(deadline);
        resolve({ code, signal, stdout, stderr });
      });
    });

    assert.equal(output.code, 0, `Electron exited with ${output.code ?? output.signal}\nSTDOUT:\n${output.stdout}\nSTDERR:\n${output.stderr}`);
    const match = output.stdout.match(/FORGE3D_ASSEMBLY_V1_PROOF (\{.*\})/);
    assert.ok(match, `Missing proof result marker.\nSTDOUT:\n${output.stdout}\nSTDERR:\n${output.stderr}`);
    const report = JSON.parse(match[1]);
    assert.equal(report.ok, true, JSON.stringify(report, null, 2));
    assert.ok(report.checks.length >= 7, `Expected >= 7 proof checks, got ${report.checks.length}`);
    console.log(JSON.stringify(report, null, 2));
  } finally {
    try { child?.kill(); } catch {}
    await fs.rm(workRoot, { recursive: true, force: true }).catch(() => {});
  }
});
