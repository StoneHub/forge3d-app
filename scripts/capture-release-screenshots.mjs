import { access, mkdir, mkdtemp, readFile, rm, stat } from 'fs/promises';
import { spawn } from 'child_process';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { resolveOpenScadLaunch } from '../electron/openscad-bin.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MIN_SCREENSHOT_WIDTH = 600;
const MIN_SCREENSHOT_HEIGHT = 400;

export const defaultScadPath = path.join(repoRoot, 'docs', 'release-assets', 'forge3d-showcase.scad');
export const defaultDistEntryPath = path.join(repoRoot, 'dist', 'index.html');

export function getDefaultOutputPath(platform = process.platform) {
  return path.join(
    repoRoot,
    'docs',
    'screenshots',
    'release',
    `forge3d-showcase-${platform}.png`,
  );
}

function readArg(argv, cwd, name, fallback) {
  const prefix = `--${name}=`;
  const match = argv.find((arg) => arg.startsWith(prefix));
  return match ? path.resolve(cwd, match.slice(prefix.length)) : fallback;
}

function readNumberArg(argv, name, fallback) {
  const prefix = `--${name}=`;
  const match = argv.find((arg) => arg.startsWith(prefix));
  const value = Number.parseInt(match ? match.slice(prefix.length) : String(fallback), 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function resolveCaptureConfig({
  argv = process.argv.slice(2),
  env = process.env,
  cwd = process.cwd(),
  platform = process.platform,
} = {}) {
  const forceRosetta = argv.includes('--force-rosetta');
  const explicitHeaded = argv.includes('--headed');
  const explicitHeadless = argv.includes('--headless');
  const headless = explicitHeadless
    ? true
    : explicitHeaded
      ? false
      : env.FORGE3D_HEADLESS !== '0';

  return {
    scadPath: readArg(argv, cwd, 'scad', defaultScadPath),
    outputPath: readArg(argv, cwd, 'output', getDefaultOutputPath(platform)),
    timeoutMs: readNumberArg(argv, 'timeout-ms', 240000),
    forceRosetta,
    headless,
  };
}

export function buildCaptureEnv({
  baseEnv = process.env,
  platform = process.platform,
  scadPath,
  outputPath,
  userDataRoot,
  headless = true,
  forceRosetta = false,
}) {
  const childEnv = {
    ...baseEnv,
    FORGE3D_SKIP_START_PREVIEWS: '1',
    FORGE3D_RELEASE_SCREENSHOT: '1',
    FORGE3D_RELEASE_SCREENSHOT_SCAD: scadPath,
    FORGE3D_RELEASE_SCREENSHOT_OUTPUT: outputPath,
    FORGE3D_SCREENSHOT_USER_DATA: userDataRoot,
    FORGE3D_HEADLESS: headless ? '1' : '0',
    ...(platform === 'linux' ? { ELECTRON_DISABLE_SANDBOX: '1' } : {}),
    ...(forceRosetta ? { FORGE3D_OPENSCAD_ARCH: 'x86_64' } : {}),
  };
  delete childEnv.ELECTRON_RUN_AS_NODE;
  return childEnv;
}

export async function verifyScreenshotPng(filePath, {
  minWidth = MIN_SCREENSHOT_WIDTH,
  minHeight = MIN_SCREENSHOT_HEIGHT,
} = {}) {
  let fileStat;
  try {
    fileStat = await stat(filePath);
  } catch {
    throw new Error(`Expected release screenshot was not created: ${filePath}`);
  }

  if (!fileStat.isFile() || fileStat.size < 24) {
    throw new Error(`Release screenshot is empty or truncated (${fileStat.size} bytes): ${filePath}`);
  }

  const buffer = await readFile(filePath);
  if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error(`Release screenshot does not have a valid PNG header: ${filePath}`);
  }
  if (buffer.subarray(12, 16).toString('ascii') !== 'IHDR') {
    throw new Error(`Release screenshot PNG is missing an IHDR chunk: ${filePath}`);
  }

  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width < minWidth || height < minHeight) {
    throw new Error(
      `Release screenshot dimensions ${width}x${height} are below minimum ${minWidth}x${minHeight}: ${filePath}`,
    );
  }

  return { bytes: fileStat.size, width, height };
}

async function ensureOpenScadRunnable({ env = process.env, forceRosetta = false } = {}) {
  const launch = resolveOpenScadLaunch({
    env: {
      ...env,
      ...(forceRosetta ? { FORGE3D_OPENSCAD_ARCH: 'x86_64' } : {}),
    },
  });
  if (!launch.command) {
    throw new Error(launch.message);
  }
  if (launch.launchWarning) {
    console.warn(launch.launchWarning);
  }
  console.log(`OpenSCAD launch mode: ${launch.archMode || 'system-default'}`);
}

async function ensureRequiredInputs({ scadPath, distEntryPath = defaultDistEntryPath }) {
  try {
    await access(distEntryPath);
  } catch {
    throw new Error(`Missing production renderer at ${distEntryPath}. Run "npm run build" first.`);
  }
  try {
    await access(scadPath);
  } catch {
    throw new Error(`Release screenshot fixture not found: ${scadPath}`);
  }
}

export async function runCaptureReleaseScreenshot(options = resolveCaptureConfig()) {
  const { scadPath, outputPath, timeoutMs, forceRosetta, headless } = options;
  const { default: electronBin } = await import('electron');

  await ensureRequiredInputs({ scadPath });
  await mkdir(path.dirname(outputPath), { recursive: true });
  await rm(outputPath, { force: true });
  await ensureOpenScadRunnable({ forceRosetta });

  const userDataRoot = await mkdtemp(path.join(os.tmpdir(), 'forge3d-release-screenshot-'));
  console.log(`Capture mode: ${headless ? 'headless' : 'headed'}`);

  try {
    await new Promise((resolve, reject) => {
      const childEnv = buildCaptureEnv({
        scadPath,
        outputPath,
        userDataRoot,
        headless,
        forceRosetta,
      });

      const child = spawn(electronBin, ['.', '--skip-start-previews'], {
        cwd: repoRoot,
        env: childEnv,
        stdio: 'inherit',
      });

      let timedOut = false;
      let forceKillTimer = null;
      const timeout = setTimeout(() => {
        timedOut = true;
        child.kill();
        forceKillTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {}
        }, 5000);
        forceKillTimer.unref?.();
        reject(new Error(`Timed out after ${timeoutMs}ms while capturing release screenshot.`));
      }, timeoutMs);

      const clearTimers = () => {
        clearTimeout(timeout);
        if (forceKillTimer) clearTimeout(forceKillTimer);
      };

      child.on('error', (err) => {
        clearTimers();
        if (!timedOut) reject(err);
      });

      child.on('exit', (code, signal) => {
        clearTimers();
        if (timedOut) return;
        if (code === 0) {
          resolve();
          return;
        }
        const detail = signal ? `terminated by signal ${signal}` : `exited with code ${code}`;
        reject(new Error(`Electron screenshot capture ${detail}.`));
      });
    });

    const verified = await verifyScreenshotPng(outputPath);
    console.log(
      `Release screenshot captured: ${outputPath} (${verified.width}x${verified.height}, ${verified.bytes} bytes)`,
    );
    return { outputPath, ...verified };
  } finally {
    await rm(userDataRoot, { recursive: true, force: true }).catch(() => {});
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  await runCaptureReleaseScreenshot();
}
