import fsSync from 'fs';
import path from 'path';
import { spawnSync as defaultSpawnSync } from 'child_process';

// Finds the PrusaSlicer the user installed. Forge3D never bundles a slicer.
const DOWNLOAD_URL = 'https://www.prusa3d.com/page/prusaslicer_424/';

function joinPathCandidate(dir, executableName, platform) {
  return platform === 'win32'
    ? path.win32.join(dir, executableName)
    : path.posix.join(dir, executableName);
}

function pathCandidates(env = {}, platform = process.platform) {
  const delimiter = platform === 'win32' ? ';' : ':';
  // The console build is the one that writes progress and errors to stdout.
  const names = platform === 'win32'
    ? ['prusa-slicer-console.exe', 'prusa-slicer.exe']
    : ['prusa-slicer', 'PrusaSlicer'];
  return String(env.PATH || '')
    .split(delimiter)
    .filter(Boolean)
    .flatMap((dir) => names.map((name) => joinPathCandidate(dir, name, platform)));
}

export function buildPrusaSlicerCandidates({ env = process.env, platform = process.platform } = {}) {
  const candidates = [];

  if (env.FORGE3D_PRUSASLICER_BIN) {
    candidates.push({ path: env.FORGE3D_PRUSASLICER_BIN, source: 'FORGE3D_PRUSASLICER_BIN' });
  }

  if (platform === 'win32') {
    const programFiles = env.ProgramFiles || env.PROGRAMFILES || 'C:\\Program Files';
    candidates.push(
      { path: path.win32.join(programFiles, 'Prusa3D', 'PrusaSlicer', 'prusa-slicer-console.exe'), source: 'Windows default install' },
      { path: path.win32.join(programFiles, 'Prusa3D', 'PrusaSlicer', 'prusa-slicer.exe'), source: 'Windows default install' },
    );
  } else if (platform === 'darwin') {
    candidates.push(
      { path: '/Applications/PrusaSlicer.app/Contents/MacOS/PrusaSlicer', source: 'macOS application bundle' },
      { path: '/Applications/Original Prusa Drivers/PrusaSlicer.app/Contents/MacOS/PrusaSlicer', source: 'macOS application bundle' },
      ...(env.HOME ? [{ path: path.posix.join(env.HOME, 'Applications/PrusaSlicer.app/Contents/MacOS/PrusaSlicer'), source: 'macOS user application bundle' }] : []),
    );
  } else {
    candidates.push(
      { path: '/usr/bin/prusa-slicer', source: 'Linux system path' },
      { path: '/usr/local/bin/prusa-slicer', source: 'Linux local path' },
    );
  }

  for (const candidate of pathCandidates(env, platform)) {
    candidates.push({ path: candidate, source: 'PATH' });
  }

  const seen = new Set();
  return candidates.filter((candidate) => {
    if (!candidate.path || seen.has(candidate.path)) return false;
    seen.add(candidate.path);
    return true;
  });
}

export function resolvePrusaSlicerBin({
  env = process.env,
  platform = process.platform,
  existsSync = fsSync.existsSync,
} = {}) {
  const candidates = buildPrusaSlicerCandidates({ env, platform });
  const match = candidates.find((candidate) => {
    try {
      return existsSync(candidate.path);
    } catch (_) {
      return false;
    }
  });

  if (match) return { path: match.path, source: match.source, candidates, error: null, message: null };

  const checked = candidates.map((candidate) => `- ${candidate.path} (${candidate.source})`).join('\n');
  return {
    path: null,
    source: null,
    candidates,
    error: 'PrusaSlicer not found.',
    message: [
      'PrusaSlicer not found.',
      `Install PrusaSlicer from ${DOWNLOAD_URL}, or set FORGE3D_PRUSASLICER_BIN to the executable path.`,
      checked ? `Checked:\n${checked}` : '',
    ].filter(Boolean).join('\n'),
  };
}

/** `--help` starts with a line such as "PrusaSlicer-2.9.7 based on Slic3r (with GUI support)". */
export function parsePrusaSlicerVersion(helpText) {
  const match = String(helpText || '').match(/PrusaSlicer-(\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?)/);
  return match ? match[1] : null;
}

export function resolvePrusaSlicerLaunch({
  env = process.env,
  platform = process.platform,
  existsSync = fsSync.existsSync,
  spawnSync = defaultSpawnSync,
} = {}) {
  const resolution = resolvePrusaSlicerBin({ env, platform, existsSync });
  if (!resolution.path) return { ...resolution, command: null, version: null };

  let result;
  try {
    // There is no --version switch; --help exits at once and names the version.
    result = spawnSync(resolution.path, ['--help'], { encoding: 'utf8', timeout: 15000, windowsHide: true });
  } catch (err) {
    result = { status: null, error: err };
  }
  const version = parsePrusaSlicerVersion(result.stdout);
  if (result.status === 0 && version) {
    return { ...resolution, command: resolution.path, version };
  }

  const detail = [result.stderr, result.error?.message].filter(Boolean).map((value) => String(value).trim()).filter(Boolean).join('\n');
  return {
    ...resolution,
    path: null,
    command: null,
    version: null,
    error: 'PrusaSlicer could not be launched.',
    message: [
      `PrusaSlicer was found at ${resolution.path}, but did not answer --help.`,
      detail,
      platform === 'darwin' ? 'On macOS, open PrusaSlicer once from Finder and approve the first-launch prompt, then try again.' : '',
    ].filter(Boolean).join('\n'),
  };
}
