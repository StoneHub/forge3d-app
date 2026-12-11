import fsSync from 'fs';
import path from 'path';

// Finds the openscad-language-server the user installed. Forge3D never bundles the LSP.
const DOWNLOAD_URL = 'https://github.com/openscad/openscad-language-server/releases';

function joinPathCandidate(dir, executableName, platform) {
  return platform === 'win32'
    ? path.win32.join(dir, executableName)
    : path.posix.join(dir, executableName);
}

function pathCandidates(env = {}, platform = process.platform) {
  const delimiter = platform === 'win32' ? ';' : ':';
  const names = platform === 'win32'
    ? ['openscad-language-server.exe', 'openscad-ls.exe']
    : ['openscad-language-server', 'openscad-ls'];
  return String(env.PATH || '')
    .split(delimiter)
    .filter(Boolean)
    .flatMap((dir) => names.map((name) => joinPathCandidate(dir, name, platform)));
}

export function buildLspCandidates({ env = process.env, platform = process.platform } = {}) {
  const candidates = [];

  if (env.FORGE3D_LSP_BIN) {
    candidates.push({ path: env.FORGE3D_LSP_BIN, source: 'FORGE3D_LSP_BIN' });
  }

  if (platform === 'win32') {
    const programFiles = env.ProgramFiles || env.PROGRAMFILES || 'C:\\Program Files';
    const localAppData = env.LOCALAPPDATA || (env.HOME ? path.win32.join(env.HOME, 'AppData', 'Local') : null);
    candidates.push(
      { path: path.win32.join(programFiles, 'openscad-language-server', 'openscad-language-server.exe'), source: 'Windows default install' },
      ...(localAppData ? [
        { path: path.win32.join(localAppData, 'Programs', 'openscad-language-server', 'openscad-language-server.exe'), source: 'Windows user install' },
      ] : []),
    );
  } else if (platform === 'darwin') {
    candidates.push(
      { path: '/usr/local/bin/openscad-language-server', source: 'Homebrew (Intel)' },
      { path: '/opt/homebrew/bin/openscad-language-server', source: 'Homebrew (Apple Silicon)' },
      { path: '/usr/local/bin/openscad-ls', source: 'Homebrew (Intel) alternate' },
      { path: '/opt/homebrew/bin/openscad-ls', source: 'Homebrew (Apple Silicon) alternate' },
      ...(env.HOME ? [
        { path: path.posix.join(env.HOME, '.local/bin/openscad-language-server'), source: 'User local bin' },
      ] : []),
    );
  } else {
    candidates.push(
      { path: '/usr/bin/openscad-language-server', source: 'Linux system path' },
      { path: '/usr/local/bin/openscad-language-server', source: 'Linux local path' },
      ...(env.HOME ? [
        { path: path.posix.join(env.HOME, '.local/bin/openscad-language-server'), source: 'User local bin' },
      ] : []),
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

export function resolveLspBin({
  env = process.env,
  platform = process.platform,
  existsSync = fsSync.existsSync,
} = {}) {
  const candidates = buildLspCandidates({ env, platform });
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
    error: 'OpenSCAD Language Server not found.',
    message: [
      'OpenSCAD Language Server not found.',
      `Install it from ${DOWNLOAD_URL}, or set FORGE3D_LSP_BIN to the executable path.`,
      checked ? `Checked:\n${checked}` : '',
    ].filter(Boolean).join('\n'),
  };
}