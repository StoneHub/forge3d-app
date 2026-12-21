import { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, shell } from 'electron'
import fs from 'fs/promises'
import fsSync from 'fs'
import path from 'path'
import os from 'os'
import { randomUUID } from 'node:crypto'
import { createScadSourceRenderer, formatScadFailure } from './scad-source.mjs'
import { fileURLToPath, pathToFileURL } from 'url'
import { spawn, spawnSync } from 'child_process'
import { resolveOpenScadLaunch } from './openscad-bin.mjs'
import { isAllowedExternalUrl, isAllowedRendererNavigation } from './security.mjs'
import { installMcpBridge } from './mcp-bridge.mjs'
import { getAppIconPath, setDevelopmentDockIcon } from './app-icons.mjs'
import { createDependencyWatcher, parseDependencyFile, selectWatchableDependencies } from './openscad-deps.mjs'
import {
  PROJECT_EXTENSION,
  buildAssemblyProjectPart,
  computePartInputKey,
  evaluateAssemblyPartStatuses,
  hashFile,
  hashFiles,
  openAssemblyProjectFile,
  saveAssemblyProjectFile,
  sha256Hex,
} from './assembly-project-io.mjs'
import { createOpenScadBooleanAdapter } from './assembly-boolean-openscad.mjs'
import { prusaSlicerAdapter } from './slicer-prusa.mjs'
import { resolveLspBin } from './lsp-bin.mjs'

// ── App bootstrap ────────────────────────────────────────────────────────────
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const isDev = !app.isPackaged
const isMcpSession = process.env.FORGE3D_MCP_CHILD === '1' && typeof process.send === 'function'
// Headless window (MCP or screenshot capture): never shows or takes focus,
// but still draws so capturePage / viewport capture works unobtrusively.
const isMcpHeadless = isMcpSession && process.env.FORGE3D_MCP_HEADLESS === '1'
const isReleaseScreenshot = process.env.FORGE3D_RELEASE_SCREENSHOT === '1'
const isHeadlessWindow = isMcpHeadless || process.env.FORGE3D_HEADLESS === '1'
const mcpSessionRoot = isMcpSession ? fsSync.mkdtempSync(path.join(os.tmpdir(), 'forge3d-mcp-')) : null
const screenshotSessionRoot = !isMcpSession && isReleaseScreenshot
  ? (process.env.FORGE3D_SCREENSHOT_USER_DATA || fsSync.mkdtempSync(path.join(os.tmpdir(), 'forge3d-screenshot-')))
  : null
const headlessSessionRoot = !isMcpSession && !isReleaseScreenshot && (isHeadlessWindow || Boolean(process.env.FORGE3D_USER_DATA))
  ? (process.env.FORGE3D_USER_DATA || fsSync.mkdtempSync(path.join(os.tmpdir(), 'forge3d-headless-')))
  : null
if (isMcpSession) app.setPath('userData', path.join(mcpSessionRoot, 'profile'))
else if (screenshotSessionRoot) app.setPath('userData', path.join(screenshotSessionRoot, 'profile'))
else if (headlessSessionRoot) app.setPath('userData', path.join(headlessSessionRoot, 'profile'))
if (isDev && !isMcpSession) await import('@dev-feedback/electron/register')
let mcpNativeRender = null
let mcpShuttingDown = false
const shutdownMcpSession = () => {
  mcpShuttingDown = true
  app.quit()
}
const mcpBridge = isMcpSession ? installMcpBridge({
  ipcMain,
  getWindow: () => mainWin,
  sessionRoot: mcpSessionRoot,
  getNativeRender: () => mcpNativeRender,
  shutdown: shutdownMcpSession,
}) : null

// ── OpenSCAD native binary ──────────────────────────────────────────────────
const OPENSCAD_RENDER_TIMEOUT_MS = 5 * 60 * 1000
const OPENSCAD_BOOLEAN_TIMEOUT_MS = 2 * 60 * 1000

// ── Config (userData JSON) ──────────────────────────────────────────────────
const CONFIG_PATH = path.join(app.getPath('userData'), 'forge3d-config.json')
const MAX_RECENT_FILES = 10
const ZOOM_MIN = 0.5
const ZOOM_MAX = 2.5
const ZOOM_STEP = 0.1

let releaseScreenshotSettled = false

function isReleaseScreenshotMode() {
  return process.env.FORGE3D_RELEASE_SCREENSHOT === '1'
}

function failReleaseScreenshot(reason) {
  if (!isReleaseScreenshotMode() || releaseScreenshotSettled) return
  releaseScreenshotSettled = true
  console.error(`[ReleaseScreenshot] ${reason}`)
  app.exit(1)
}

function buildStableChildProcessEnv(overrides = {}) {
  const userProfile = process.env.USERPROFILE || os.homedir()
  const appData = process.env.APPDATA || (userProfile ? path.join(userProfile, 'AppData', 'Roaming') : undefined)
  const localAppData = process.env.LOCALAPPDATA || (userProfile ? path.join(userProfile, 'AppData', 'Local') : undefined)
  const tempDir = process.env.TEMP || process.env.TMP || (localAppData ? path.join(localAppData, 'Temp') : os.tmpdir())
  const homeDrive = process.env.HOMEDRIVE || (userProfile ? path.parse(userProfile).root.replace(/[\\\/]+$/, '') : undefined)
  const homePath = process.env.HOMEPATH || (userProfile && homeDrive && userProfile.startsWith(`${homeDrive}\\`) ? userProfile.slice(homeDrive.length) : undefined)

  return {
    ...process.env,
    USERPROFILE: userProfile,
    HOME: process.env.HOME || userProfile,
    APPDATA: appData,
    LOCALAPPDATA: localAppData,
    TEMP: tempDir,
    TMP: tempDir,
    HOMEDRIVE: homeDrive,
    HOMEPATH: homePath,
    ...overrides,
  }
}

function shouldSkipStartupPreviewGeneration() {
  return process.argv.includes('--skip-start-previews') || process.env.FORGE3D_SKIP_START_PREVIEWS === '1'
}

function shouldForceStartupPreviewGeneration() {
  return process.argv.includes('--refresh-start-previews') || process.env.FORGE3D_REFRESH_START_PREVIEWS === '1'
}

async function maybeGenerateStartPreviewsOnStartup() {
  if (!isDev || isMcpSession || isHeadlessWindow) return
  if (shouldSkipStartupPreviewGeneration()) {
    console.log('[StartPreviews] Skipping startup preview generation')
    return
  }

  const scriptPath = path.join(__dirname, '..', 'scripts', 'generate-start-previews.mjs')
  if (!fsSync.existsSync(scriptPath)) {
    console.warn('[StartPreviews] Preview script not found:', scriptPath)
    return
  }

  const nodeBin = process.platform === 'win32' ? 'node.exe' : 'node'
  const args = [scriptPath, shouldForceStartupPreviewGeneration() ? '--force' : '--changed-only']
  console.log(`[StartPreviews] Running ${path.basename(scriptPath)} ${args.slice(1).join(' ')}`)

  await new Promise((resolve) => {
    const child = spawn(nodeBin, args, {
      cwd: path.join(__dirname, '..'),
      env: buildStableChildProcessEnv(),
      stdio: 'inherit',
    })

    child.on('error', (err) => {
      console.warn('[StartPreviews] Failed to start preview generation:', err.message)
      resolve()
    })

    child.on('exit', (code) => {
      if (code !== 0) {
        console.warn('[StartPreviews] Preview generation exited with code', code)
      }
      resolve()
    })
  })
}

function getPreferredDocumentsPath(env = process.env) {
  const userProfile = env.USERPROFILE || process.env.USERPROFILE || os.homedir()
  return userProfile ? path.join(userProfile, 'Documents') : null
}

async function ensureNativeToolUserFolders(env = process.env) {
  const candidateDirs = [
    getPreferredDocumentsPath(env),
    env.APPDATA,
    env.LOCALAPPDATA,
    env.TEMP,
    env.TMP,
  ].filter(Boolean)

  await Promise.all(
    [...new Set(candidateDirs)].map((dirPath) => fs.mkdir(dirPath, { recursive: true }).catch(() => {})),
  )
}

function loadConfig() {
  try {
    if (fsSync.existsSync(CONFIG_PATH)) {
      return JSON.parse(fsSync.readFileSync(CONFIG_PATH, 'utf8'))
    }
  } catch (_) {}
  return { recentFiles: [], workspaceFolder: null, zoomFactor: 1 }
}

function saveConfig(config) {
  try {
    fsSync.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), 'utf8')
  } catch (err) {
    console.warn('[Config] Failed to save:', err.message)
  }
}

function addRecentFile(filePath) {
  const config = loadConfig()
  // Remove duplicate if exists, then prepend
  config.recentFiles = [filePath, ...config.recentFiles.filter(f => f !== filePath)].slice(0, MAX_RECENT_FILES)
  saveConfig(config)
  return config.recentFiles
}

function clampZoomFactor(value) {
  if (!Number.isFinite(value)) return 1
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(value * 100) / 100))
}

function getSavedZoomFactor() {
  return clampZoomFactor(loadConfig().zoomFactor ?? 1)
}

function getWindowZoomFactor(win) {
  if (!win?.webContents) return getSavedZoomFactor()
  return clampZoomFactor(win.webContents.getZoomFactor())
}

function safeSendToWindow(win, channel, ...args) {
  if (!win || win.isDestroyed() || !win.webContents || win.webContents.isDestroyed()) return false
  try {
    win.webContents.send(channel, ...args)
    return true
  } catch (err) {
    console.warn(`[IPC] Failed to send ${channel}:`, err.message)
    return false
  }
}

function persistZoomFactor(zoomFactor) {
  const config = loadConfig()
  config.zoomFactor = clampZoomFactor(zoomFactor)
  saveConfig(config)
  return config.zoomFactor
}

function notifyZoomChange(win, zoomFactor = getWindowZoomFactor(win)) {
  safeSendToWindow(win, 'zoom:changed', clampZoomFactor(zoomFactor))
}

function setWindowZoomFactor(win, zoomFactor, { persist = true, notify = true } = {}) {
  const nextZoom = clampZoomFactor(zoomFactor)
  if (win?.webContents && !win.isDestroyed()) {
    win.webContents.setZoomFactor(nextZoom)
  }
  if (persist) persistZoomFactor(nextZoom)
  if (notify) notifyZoomChange(win, nextZoom)
  return nextZoom
}

function adjustWindowZoomFactor(win, delta, options) {
  return setWindowZoomFactor(win, getWindowZoomFactor(win) + delta, options)
}

// ── LSP process ────────────────────────────────────────────────────────────
let lspProcess = null
let lspIpcRegistered = false
let lspStatus = {
  state: 'unavailable',
  path: null,
  source: null,
  message: 'OpenSCAD Language Server not detected.',
}

function updateLspStatus(nextStatus, win = mainWin) {
  lspStatus = { ...lspStatus, ...nextStatus }
  safeSendToWindow(win, 'lsp:status', lspStatus)
}

function spawnLSP(win) {
  const resolution = resolveLspBin()
  const lspBin = resolution.path || null

  if (!lspBin || !fsSync.existsSync(lspBin)) {
    updateLspStatus({
      state: 'unavailable',
      path: null,
      source: null,
      message: resolution.error || 'Optional external openscad-language-server not found.',
    }, win)
    return
  }

  try {
    lspProcess = spawn(lspBin, ['--stdio'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: buildStableChildProcessEnv(),
    })

    let buf = ''
    lspProcess.stdout.on('data', (chunk) => {
      buf += chunk.toString()
      // Parse LSP framing: Content-Length: N\r\n\r\n{...}
      while (true) {
        const headerEnd = buf.indexOf('\r\n\r\n')
        if (headerEnd === -1) break
        const header = buf.slice(0, headerEnd)
        const lenMatch = header.match(/Content-Length:\s*(\d+)/i)
        if (!lenMatch) { buf = buf.slice(headerEnd + 4); continue }
        const len = parseInt(lenMatch[1])
        if (buf.length < headerEnd + 4 + len) break
        const body = buf.slice(headerEnd + 4, headerEnd + 4 + len)
        buf = buf.slice(headerEnd + 4 + len)
        try { safeSendToWindow(win, 'lsp-recv', JSON.parse(body)) } catch (_) {}
      }
    })

    lspProcess.stderr.on('data', (d) => console.warn('[LSP stderr]', d.toString()))
    lspProcess.on('error', (err) => {
      console.warn('[LSP] spawn error:', err.message)
      lspProcess = null
      updateLspStatus({
        state: 'error',
        path: lspBin,
        source: resolution.source,
        message: `LSP failed to start: ${err.message}`,
      }, win)
    })
    lspProcess.on('exit', (code) => {
      console.log('[LSP] exited with code', code)
      lspProcess = null
      if (lspStatus.state === 'running') {
        updateLspStatus({
          state: code === 0 ? 'unavailable' : 'error',
          path: lspBin,
          source: resolution.source,
          message: code === 0 ? 'OpenSCAD Language Server stopped.' : `OpenSCAD Language Server exited with code ${code}.`,
        }, win)
      }
    })

    if (!lspIpcRegistered) {
      ipcMain.on('lsp-send', (_event, msg) => {
        if (!lspProcess?.stdin?.writable) return
        const body = JSON.stringify(msg)
        lspProcess.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`)
      })
      lspIpcRegistered = true
    }

    updateLspStatus({
      state: 'running',
      path: lspBin,
      source: resolution.source,
      message: null,
    }, win)
    console.log('[LSP] started PID', lspProcess.pid)
  } catch (err) {
    console.warn('[LSP] failed to spawn:', err.message)
    updateLspStatus({
      state: 'error',
      path: lspBin,
      source: resolution.source,
      message: `LSP failed to start: ${err.message}`,
    }, win)
  }
}

// ── Dynamic menu builder ────────────────────────────────────────────────────
let mainWin = null
let activeFileWatcher = null
let activeWatchedFilePath = null
let activeFileWatchTimer = null
let activeOpenScadRender = null
let activeAssemblyBoolean = null

function getWindowIconPath() {
  return getAppIconPath({ appRoot: path.join(__dirname, '..'), isPackaged: app.isPackaged })
}

function stopWatchingFile() {
  if (activeFileWatchTimer) {
    clearTimeout(activeFileWatchTimer)
    activeFileWatchTimer = null
  }
  if (activeFileWatcher) {
    try {
      activeFileWatcher.close()
    } catch (_) {}
    activeFileWatcher = null
  }
  activeWatchedFilePath = null
}

function watchFilePath(filePath) {
  stopWatchingFile()

  if (!filePath || !fsSync.existsSync(filePath)) {
    return { watching: false, filePath: null }
  }

  activeWatchedFilePath = filePath

  try {
    activeFileWatcher = fsSync.watch(filePath, { persistent: false }, (eventType) => {
      if (!activeWatchedFilePath) return
      if (activeFileWatchTimer) clearTimeout(activeFileWatchTimer)
      activeFileWatchTimer = setTimeout(() => {
        const watchedPath = activeWatchedFilePath
        const exists = fsSync.existsSync(watchedPath)
        safeSendToWindow(mainWin, 'file:changed', {
          filePath: watchedPath,
          eventType,
          exists,
        })
        if (!exists) {
          stopWatchingFile()
          return
        }
        watchFilePath(watchedPath)
      }, 120)
    })

    activeFileWatcher.on?.('error', (err) => {
      console.warn('[FileWatch] Watch error:', err.message)
      stopWatchingFile()
    })

    return { watching: true, filePath }
  } catch (err) {
    console.warn('[FileWatch] Failed to watch file:', err.message)
    stopWatchingFile()
    return { watching: false, filePath, error: err.message }
  }
}

function buildAppMenu() {
  const config = loadConfig()
  const recentSubmenu = config.recentFiles.length > 0
    ? [
        ...config.recentFiles.map(fp => ({
          label: fp,
          click: () => safeSendToWindow(mainWin, 'menu-action', `open-recent:${fp}`),
        })),
        { type: 'separator' },
        { label: 'Clear Recent Files', click: () => {
          const cfg = loadConfig()
          cfg.recentFiles = []
          saveConfig(cfg)
          buildAppMenu() // Rebuild menu
        }},
      ]
    : [{ label: 'No recent files', enabled: false }]

  const sendMenuAction = (action) => safeSendToWindow(mainWin, 'menu-action', action)

  const menu = Menu.buildFromTemplate([
    {
      label: 'File',
      submenu: [
        { label: 'New', accelerator: 'CmdOrCtrl+N', click: () => sendMenuAction('new-file') },
        { label: 'Open...', accelerator: 'CmdOrCtrl+O', click: () => sendMenuAction('open-file') },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => sendMenuAction('save-file') },
        { type: 'separator' },
        { label: 'Recent Files', submenu: recentSubmenu },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: () => setWindowZoomFactor(mainWin, 1) },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', click: () => adjustWindowZoomFactor(mainWin, ZOOM_STEP) },
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => adjustWindowZoomFactor(mainWin, -ZOOM_STEP) },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
  ])
  Menu.setApplicationMenu(menu)
}

// ── Window ──────────────────────────────────────────────────────────────────
function createWindow() {
  const initialZoom = getSavedZoomFactor()
  const windowIcon = getWindowIconPath()
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    title: 'Forge3D',
    backgroundColor: '#101215',
    icon: windowIcon,
    autoHideMenuBar: true,
    ...(isHeadlessWindow ? { show: false, paintWhenInitiallyHidden: true } : {}),
    ...(process.platform === 'win32'
      ? {
          titleBarStyle: 'hidden',
          titleBarOverlay: {
            color: '#16181e',
            symbolColor: '#9299a8',
            height: 40,
          },
        }
      : {}),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.cjs'),
      // A hidden window is otherwise throttled and stops animation frames.
      ...(isHeadlessWindow ? { backgroundThrottling: false } : {}),
    },
  })

  mainWin = win
  win.on('closed', () => {
    if (mainWin === win) mainWin = null
    if (isReleaseScreenshotMode() && !releaseScreenshotSettled) {
      failReleaseScreenshot('Window closed before release screenshot completed.')
    }
  })
  mcpBridge?.watchWindow(win)
  if (isReleaseScreenshotMode()) {
    win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame) return
      failReleaseScreenshot(`Renderer failed to load (${errorCode}): ${errorDescription}${validatedURL ? ` (${validatedURL})` : ''}`)
    })
    win.webContents.on('render-process-gone', (_event, details) => {
      failReleaseScreenshot(`Renderer process exited unexpectedly (${details?.reason || 'unknown'}, code ${details?.exitCode ?? 'n/a'}).`)
    })
  }
  if (isMcpSession) {
    win.setTitle('Forge3D · isolated MCP session')
    win.on('page-title-updated', (event) => event.preventDefault())
  }
  buildAppMenu()
  win.setMenuBarVisibility(false)
  setWindowZoomFactor(win, initialZoom, { persist: false, notify: false })

  const useDevServer = isDev
    && !isReleaseScreenshotMode()
    && !isMcpSession
    && process.env.FORGE3D_USE_DIST !== '1'
    && !(isHeadlessWindow && process.env.FORGE3D_DEV_SERVER !== '1')
  const packagedEntryPath = path.join(__dirname, '..', 'dist', 'index.html')
  const rendererEntryUrl = useDevServer
    ? 'http://localhost:5173'
    : pathToFileURL(packagedEntryPath).href

  if (useDevServer) {
    win.loadURL(rendererEntryUrl)
    win.webContents.openDevTools({ mode: 'detach' })
  } else {
    win.loadFile(packagedEntryPath)
  }

  win.webContents.on('did-finish-load', () => {
    notifyZoomChange(win, getWindowZoomFactor(win))
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) {
      shell.openExternal(url).catch((err) => console.warn('[Navigation] Failed to open external URL:', err.message))
    }
    return { action: 'deny' }
  })

  win.webContents.on('will-navigate', (event, url) => {
    if (isAllowedRendererNavigation(url, {
      isDev: useDevServer,
      packagedEntryUrl: rendererEntryUrl,
    })) return
    event.preventDefault()
    if (isAllowedExternalUrl(url)) {
      shell.openExternal(url).catch((err) => console.warn('[Navigation] Failed to open external URL:', err.message))
    }
  })

  win.webContents.on('before-input-event', (event, input) => {
    const modifier = input.control || input.meta
    if (!modifier || input.alt || input.type !== 'keyDown') return

    const code = input.code || ''
    const key = input.key || ''

    if (key === '0' || code === 'Digit0' || code === 'Numpad0') {
      event.preventDefault()
      setWindowZoomFactor(win, 1)
      return
    }

    if (key === '-' || key === '_' || code === 'Minus' || code === 'NumpadSubtract') {
      event.preventDefault()
      adjustWindowZoomFactor(win, -ZOOM_STEP)
      return
    }

    if (key === '+' || key === '=' || code === 'Equal' || code === 'NumpadAdd') {
      event.preventDefault()
      adjustWindowZoomFactor(win, ZOOM_STEP)
    }
  })

  spawnLSP(win)
}

function getRenderScratchDir() {
  const baseDir = app?.isReady?.() ? app.getPath('temp') : os.tmpdir()
  const scratchDir = path.join(baseDir, 'forge3d-render-cache')
  fsSync.mkdirSync(scratchDir, { recursive: true })
  return scratchDir
}

function buildRenderPaths() {
  const ts = randomUUID()
  const scratchDir = getRenderScratchDir()

  return {
    inputPath: path.join(scratchDir, `.forge3d-preview-${ts}.scad`),
    outputPath: path.join(scratchDir, `forge3d_${ts}.stl`),
  }
}

function buildRenderArgs(inputPath, outputPath, defineOverrides = [], dependencyPath = null) {
  return [
    ...defineOverrides.flatMap((entry) => ['-D', entry]),
    ...(dependencyPath ? ['-d', dependencyPath] : []),
    '-o',
    outputPath,
    inputPath,
  ]
}

function getOpenScadResolution() {
  return resolveOpenScadLaunch({
    env: process.env,
    platform: process.platform,
  })
}

function buildRenderCommand(inputPath, outputPath, defineOverrides = [], launch = null, dependencyPath = null) {
  const openscadLaunch = launch || getOpenScadResolution()
  const bin = openscadLaunch.command || 'openscad'
  const renderedArgs = buildRenderArgs(inputPath, outputPath, defineOverrides, dependencyPath)
    .map((entry) => `"${entry}"`)
    .join(' ')
  const prefixArgs = openscadLaunch.argsPrefix?.length
    ? ` ${openscadLaunch.argsPrefix.map((entry) => `"${entry}"`).join(' ')}`
    : ''
  return `"${bin}"${prefixArgs} ${renderedArgs}`
}

function buildOpenScadSpawnArgs(launch, inputPath, outputPath, defineOverrides = [], dependencyPath = null) {
  return [
    ...(launch.argsPrefix || []),
    ...buildRenderArgs(inputPath, outputPath, defineOverrides, dependencyPath),
  ]
}

function formatShellCommand(command, args = []) {
  return `"${command}" ${args
    .map((entry) => `"${entry}"`)
    .join(' ')}`
}

function emitOpenScadProgress(webContents, payload) {
  if (!webContents || webContents.isDestroyed()) return
  try {
    webContents.send('openscad:progress', payload)
  } catch (err) {
    console.warn('[OpenSCAD] Failed to send progress event:', err.message)
  }
}

const activeAssemblyRenders = new Set()

async function renderScadInput(
  inputPath,
  outputPath,
  {
    removeInput = false,
    cwd = undefined,
    requestId = null,
    webContents = null,
    defineOverrides = [],
    stdinCode = null,
    trackActiveDesignRender = true,
    timeoutMs = OPENSCAD_RENDER_TIMEOUT_MS,
    emitProgress = true,
    onSession = null,
  } = {},
) {
  // With stdinCode, OpenSCAD reads the source from stdin ('-'); inputPath is
  // then only the debug copy.
  const inputArg = typeof stdinCode === 'string' ? '-' : inputPath
  // OpenSCAD resolves includes relative to the generated file, not just cwd.
  const env = buildStableChildProcessEnv(cwd ? {
    OPENSCADPATH: [cwd, process.env.OPENSCADPATH].filter(Boolean).join(path.delimiter),
  } : {})
  let stdout = ''
  let stderr = ''
  let renderSucceeded = false
  // OpenSCAD lists every file it read (include, use, import, surface) here.
  const dependencyPath = `${outputPath}.d`
  const notifyProgress = (payload) => {
    if (emitProgress) emitOpenScadProgress(webContents, payload)
  }

  const cleanupArtifacts = async () => {
    if (removeInput && renderSucceeded) {
      await fs.unlink(inputPath).catch(() => {})
    }
    await fs.unlink(outputPath).catch(() => {})
    await fs.unlink(dependencyPath).catch(() => {})
  }

  try {
    await ensureNativeToolUserFolders(env)
    const startedAt = Date.now()
    const openscadLaunch = getOpenScadResolution()
    const command = buildRenderCommand(inputArg, outputPath, defineOverrides, openscadLaunch, dependencyPath)
    if (!openscadLaunch.command) {
      const err = new Error(openscadLaunch.message)
      err.code = 'ENOENT'
      err.stdout = stdout
      err.stderr = openscadLaunch.message
      err.command = command
      err.debugSourcePath = inputPath
      err.elapsedMs = Date.now() - startedAt
      throw err
    }

    return await new Promise((resolve, reject) => {
      const spawnArgs = buildOpenScadSpawnArgs(openscadLaunch, inputArg, outputPath, defineOverrides, dependencyPath)
      const child = spawn(openscadLaunch.command, spawnArgs, {
        cwd,
        env,
        windowsHide: true,
      })

      const renderSession = {
        requestId,
        child,
        cancelled: false,
        cancelReason: null,
      }
      if (typeof onSession === 'function') {
        onSession(renderSession)
      } else if (trackActiveDesignRender) {
        activeOpenScadRender = renderSession
      } else {
        activeAssemblyRenders.add(renderSession)
      }

      const finish = async (handler) => {
        if (!onSession && trackActiveDesignRender && activeOpenScadRender === renderSession) {
          activeOpenScadRender = null
        } else if (!onSession && !trackActiveDesignRender) {
          activeAssemblyRenders.delete(renderSession)
        }
        try {
          await handler()
        } catch (err) {
          reject(err)
        }
      }

      const attachProcessOutput = (chunk, stream) => {
        const text = chunk.toString()
        if (!text) return
        if (stream === 'stdout') stdout += text
        else stderr += text
        notifyProgress({
          requestId,
          phase: stream,
          text,
          elapsedMs: Date.now() - startedAt,
        })
      }

      const killTimer = setTimeout(() => {
        renderSession.cancelled = true
        renderSession.cancelReason = 'timeout'
        try {
          child.kill()
        } catch (_) {}
      }, timeoutMs)

      notifyProgress({
        requestId,
        phase: 'started',
        command: formatShellCommand(openscadLaunch.command, spawnArgs),
        defineOverrides,
        launchMode: openscadLaunch.archMode || null,
        launchWarning: openscadLaunch.launchWarning || null,
        inputPath,
        outputPath,
        cwd: cwd || null,
        elapsedMs: 0,
      })

      if (inputArg === '-') {
        child.stdin.on('error', () => {}) // a failed launch surfaces through 'error'/'close'
        child.stdin.end(stdinCode, 'utf8')
      } else {
        child.stdin?.end()
      }

      child.stdout.on('data', (chunk) => attachProcessOutput(chunk, 'stdout'))
      child.stderr.on('data', (chunk) => attachProcessOutput(chunk, 'stderr'))

      child.on('error', (err) => {
        clearTimeout(killTimer)
        finish(async () => {
          err.stdout = stdout
          err.stderr = stderr
          err.command = command
          err.debugSourcePath = inputPath
          err.elapsedMs = Date.now() - startedAt
          await cleanupArtifacts()
          reject(err)
        })
      })

      child.on('close', (code, signal) => {
        clearTimeout(killTimer)
        finish(async () => {
          if (renderSession.cancelled) {
            const cancelledByUser = renderSession.cancelReason === 'user'
            const err = new Error(
              cancelledByUser
                ? 'OpenSCAD render cancelled.'
                : `OpenSCAD render timed out after ${Math.round(timeoutMs / 1000)}s.`,
            )
            err.cancelled = cancelledByUser
            err.timedOut = !cancelledByUser
            err.code = Number.isInteger(code) ? code : null
            err.signal = signal || null
            err.stdout = stdout
            err.stderr = stderr
            err.command = command
            err.debugSourcePath = inputPath
            err.elapsedMs = Date.now() - startedAt
            notifyProgress({
              requestId,
              phase: cancelledByUser ? 'cancelled' : 'timed_out',
              elapsedMs: err.elapsedMs,
            })
            await cleanupArtifacts()
            reject(err)
            return
          }

          if (code !== 0) {
            const err = new Error(`OpenSCAD exited with code ${code}${signal ? ` (${signal})` : ''}.`)
            err.code = Number.isInteger(code) ? code : null
            err.signal = signal || null
            err.stdout = stdout
            err.stderr = stderr
            err.command = command
            err.debugSourcePath = inputPath
            err.elapsedMs = Date.now() - startedAt
            notifyProgress({
              requestId,
              phase: 'exited',
              exitCode: err.code,
              signal: err.signal,
              elapsedMs: err.elapsedMs,
            })
            await cleanupArtifacts()
            reject(err)
            return
          }

          const stlBuffer = await fs.readFile(outputPath)
          const dependencies = parseDependencyFile(await fs.readFile(dependencyPath, 'utf8').catch(() => ''))
          renderSucceeded = true
          notifyProgress({
            requestId,
            phase: 'finished',
            elapsedMs: Date.now() - startedAt,
            stlBytes: stlBuffer.length,
          })
          await cleanupArtifacts()
          resolve({
            stlBuffer,
            stdout,
            stderr,
            command,
            dependencies,
          })
        })
      })
    })
  } catch (err) {
    if (!onSession && trackActiveDesignRender && activeOpenScadRender?.requestId === requestId) {
      activeOpenScadRender = null
    }
    throw err
  }
}

const renderScadSource = createScadSourceRenderer({
  renderInput: renderScadInput,
  createPaths: buildRenderPaths,
})

const preserveFailedBooleanWrapper = isDev || process.env.FORGE3D_KEEP_FAILED_BOOLEAN_WRAPPER === '1'
let lastFailedBooleanWrapperPath = null

const openScadBooleanAdapter = createOpenScadBooleanAdapter({
  renderInput: renderScadInput,
  createWorkDir: () => fs.mkdtemp(path.join(getRenderScratchDir(), 'boolean-')),
  preserveFailedWrapper: preserveFailedBooleanWrapper,
})

function renderScadCode(code, options = {}) {
  return renderScadSource({ ...options, code })
}

// ── File dialogs ─────────────────────────────────────────────────────────────
function buildCaptureFileName() {
  const now = new Date()
  const pad = (value) => String(value).padStart(2, '0')
  return `forge3d-render-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.png`
}

ipcMain.handle('dialog:openFile', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: 'Open SCAD file',
    filters: [{ name: 'SCAD files', extensions: ['scad', 'txt'] }],
    properties: ['openFile'],
  })

  if (canceled || filePaths.length === 0) return null

  const filePath = filePaths[0]
  const content = await fs.readFile(filePath, 'utf8')
  // Auto-add to recent files
  addRecentFile(filePath)
  buildAppMenu()
  return { filePath, content, name: path.basename(filePath) }
})

ipcMain.handle('dialog:saveFile', async (_event, payload = {}) => {
  const { content = '', filePath: existingPath, suggestedName = 'model.scad' } = payload
  let filePath = existingPath

  if (!filePath) {
    const { canceled, filePath: chosenPath } = await dialog.showSaveDialog({
      title: 'Save SCAD file',
      defaultPath: suggestedName,
      filters: [{ name: 'SCAD files', extensions: ['scad'] }],
    })
    if (canceled || !chosenPath) return null
    filePath = chosenPath
  }

  await fs.writeFile(filePath, content, 'utf8')
  return { filePath, name: path.basename(filePath) }
})

// Exports open beside the model they came from, not in the OS default folder.
function exportDefaultPath(suggestedName, sourcePath) {
  const name = path.basename(String(suggestedName || 'model'))
  return typeof sourcePath === 'string' && path.isAbsolute(sourcePath)
    ? path.join(path.dirname(sourcePath), name)
    : name
}

ipcMain.handle('dialog:saveStlFile', async (_event, payload = {}) => {
  const { content = '', filePath: existingPath, suggestedName = 'model.stl', sourcePath } = payload
  let filePath = existingPath

  if (!filePath) {
    const { canceled, filePath: chosenPath } = await dialog.showSaveDialog({
      title: 'Export STL',
      defaultPath: exportDefaultPath(suggestedName, sourcePath),
      filters: [{ name: 'STL files', extensions: ['stl'] }],
    })
    if (canceled || !chosenPath) return null
    filePath = chosenPath
  }

  // An export is not a document: it stays out of Recent Files.
  await fs.writeFile(filePath, content, 'utf8')
  return { filePath, name: path.basename(filePath) }
})

ipcMain.handle('dialog:saveGcodeFile', async (_event, payload = {}) => {
  const { content = '', suggestedName = 'model.gcode', sourcePath } = payload
  if (typeof content !== 'string' || !content) throw new Error('No G-code to save.')
  const { canceled, filePath } = await dialog.showSaveDialog({
    title: 'Export GRBL G-code',
    defaultPath: exportDefaultPath(suggestedName, sourcePath),
    filters: [{ name: 'G-code files', extensions: ['gcode', 'nc', 'ngc'] }],
  })
  if (canceled || !filePath) return null
  await fs.writeFile(filePath, content, 'utf8')
  return { filePath, name: path.basename(filePath) }
})

ipcMain.handle('assembly:importPart', async (_event, options = {}) => {
  const requestedKind = options?.kind === 'stl' || options?.kind === 'scad' ? options.kind : 'any'
  const extensions = requestedKind === 'stl'
    ? ['stl']
    : requestedKind === 'scad'
      ? ['scad']
      : ['scad', 'stl']

  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: requestedKind === 'stl' ? 'Import STL Part' : requestedKind === 'scad' ? 'Import SCAD Part' : 'Import Assembly Part',
    filters: [
      { name: requestedKind === 'stl' ? 'STL files' : requestedKind === 'scad' ? 'SCAD files' : 'Assembly files', extensions },
      { name: 'All supported files', extensions: ['scad', 'stl'] },
    ],
    properties: ['openFile'],
  })

  if (canceled || filePaths.length === 0) return null

  const filePath = filePaths[0]
  const extension = path.extname(filePath).toLowerCase()

  try {
    let stlBuffer = null
    let sourceKind = 'stl-file'
    let build = null

    if (extension === '.stl') {
      stlBuffer = await fs.readFile(filePath)
      sourceKind = 'stl-file'
      const digest = await hashFile(filePath)
      build = {
        ...(digest ? { sources: { [filePath]: digest } } : {}),
        key: computePartInputKey({ kind: 'stl' }),
        lastGood: sha256Hex(stlBuffer),
      }
    } else if (extension === '.scad') {
      const rendered = await renderScadSource({
        sourcePath: filePath,
        sourceName: path.basename(filePath),
        trackActiveDesignRender: false,
      })
      stlBuffer = rendered.stlBuffer
      sourceKind = 'scad-file'
      const depList = [...new Set([filePath, ...(rendered.dependencies || [])])]
      const { hashes } = await hashFiles(depList)
      const openscadVersion = getOpenScadResolution().version || null
      build = {
        ...(Object.keys(hashes).length > 0 ? { sources: hashes } : {}),
        key: computePartInputKey({ kind: 'scad' }),
        lastGood: sha256Hex(stlBuffer),
        ...(openscadVersion ? { openscadVersion } : {}),
      }
    } else {
      return { error: `Unsupported file type: ${extension}` }
    }

    addRecentFile(filePath)
    buildAppMenu()

    return {
      name: path.basename(filePath),
      source: {
        kind: sourceKind,
        filePath,
      },
      build,
      stl: Array.from(stlBuffer),
    }
  } catch (err) {
    return { error: err.forgeMessage || err.stderr || err.stdout || err.message || String(err) }
  }
})

// Opens a .forge3d project, or a version 1 .forge3dscene.json scene.
ipcMain.handle('assembly:openScene', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: 'Open Assembly',
    filters: [
      { name: 'Forge3D Assembly', extensions: ['forge3d', 'json'] },
    ],
    properties: ['openFile'],
  })

  if (canceled || filePaths.length === 0) return null

  const filePath = filePaths[0]
  if (path.extname(filePath).toLowerCase() === PROJECT_EXTENSION) {
    const opened = await openAssemblyProjectFile(filePath)
    if (opened.error) return { error: opened.error }
    return { type: 'project', filePath, name: path.basename(filePath), ...opened }
  }
  const content = await fs.readFile(filePath, 'utf8')
  return { type: 'scene-v1', filePath, content, name: path.basename(filePath) }
})

// Always writes a .forge3d project. A version 1 scene is never overwritten:
// saving one asks where to put the new project file.
ipcMain.handle('assembly:saveProject', async (_event, payload = {}) => {
  const { doc, meshes = {}, suggestedName = `assembly${PROJECT_EXTENSION}` } = payload
  if (!doc || !Array.isArray(doc.parts)) return { error: 'Nothing to save.' }
  let filePath = typeof payload.filePath === 'string' && payload.filePath.toLowerCase().endsWith(PROJECT_EXTENSION)
    ? payload.filePath
    : null

  if (!filePath) {
    const { canceled, filePath: chosenPath } = await dialog.showSaveDialog({
      title: 'Save Assembly',
      // A version 1 scene's project goes beside it, as the open message says.
      defaultPath: typeof payload.filePath === 'string' ? path.join(path.dirname(payload.filePath), suggestedName) : suggestedName,
      filters: [{ name: 'Forge3D Assembly', extensions: ['forge3d'] }],
    })
    if (canceled || !chosenPath) return null
    filePath = chosenPath.toLowerCase().endsWith(PROJECT_EXTENSION) ? chosenPath : `${chosenPath}${PROJECT_EXTENSION}`
  }

  try {
    const saved = await saveAssemblyProjectFile({ filePath, doc, meshes })
    if (saved?.contentHash) {
      lastSavedAssemblyProjects.set(filePath, { contentHash: saved.contentHash, atMs: Date.now() })
    }
    return saved
  } catch (err) {
    return { error: err.message }
  }
})

ipcMain.handle('assembly:runBoolean', async (_event, payload = {}) => {
  const { requestId = null, operation, operands } = payload
  if (activeAssemblyBoolean) {
    activeAssemblyBoolean.cancelled = true
    activeAssemblyBoolean.cancelReason = 'user'
    try { activeAssemblyBoolean.child.kill() } catch (_) {}
    activeAssemblyBoolean = null
  }

  let sessionRef = null
  try {
    const result = await openScadBooleanAdapter.run(
      { operation, operands },
      {
        requestId,
        timeoutMs: OPENSCAD_BOOLEAN_TIMEOUT_MS,
        emitProgress: false,
        preserveFailedWrapper: preserveFailedBooleanWrapper,
        onSession: (session) => {
          sessionRef = session
          activeAssemblyBoolean = session
        },
      },
    )
    lastFailedBooleanWrapperPath = null
    return {
      ok: true,
      engine: result.engine,
      stl: Array.from(result.stlBuffer),
      triangleCount: result.triangleCount,
      warnings: result.warnings,
      diagnostics: {
        stdout: result.stdout,
        stderr: result.stderr,
        warnings: result.warnings,
        command: result.command,
        elapsedMs: result.elapsedMs,
      },
    }
  } catch (err) {
    lastFailedBooleanWrapperPath = typeof err?.diagnostics?.wrapperPath === 'string'
      ? err.diagnostics.wrapperPath
      : null
    return {
      ok: false,
      error: err.forgeMessage || err.message || String(err),
      diagnostics: err.diagnostics || {
        stdout: err.stdout || '',
        stderr: err.stderr || '',
        warnings: [],
        command: err.command || null,
        exitCode: Number.isInteger(err.code) ? err.code : null,
        elapsedMs: err.elapsedMs || null,
        cancelled: Boolean(err.cancelled),
        timedOut: Boolean(err.timedOut),
        wrapperPath: null,
      },
    }
  } finally {
    if (sessionRef && activeAssemblyBoolean === sessionRef) {
      activeAssemblyBoolean = null
    }
  }
})

ipcMain.handle('assembly:cancelBoolean', async (_event, { requestId } = {}) => {
  if (!activeAssemblyBoolean) return { cancelled: false, reason: 'no-active-boolean' }
  if (requestId && activeAssemblyBoolean.requestId && activeAssemblyBoolean.requestId !== requestId) {
    return { cancelled: false, reason: 'request-mismatch' }
  }

  activeAssemblyBoolean.cancelled = true
  activeAssemblyBoolean.cancelReason = 'user'
  try {
    activeAssemblyBoolean.child.kill()
    return { cancelled: true }
  } catch (err) {
    return { cancelled: false, reason: err.message }
  }
})

ipcMain.handle('assembly:openBooleanWrapper', async (_event, { wrapperPath } = {}) => {
  const target = typeof wrapperPath === 'string' && wrapperPath.trim()
    ? path.resolve(wrapperPath.trim())
    : lastFailedBooleanWrapperPath
  if (!target) return { ok: false, error: 'No preserved boolean wrapper is available.' }

  const scratchRoot = path.resolve(getRenderScratchDir())
  const relative = path.relative(scratchRoot, target)
  const insideScratch = Boolean(relative && !relative.startsWith('..') && !path.isAbsolute(relative))
  if (!insideScratch || path.basename(target) !== 'boolean.scad') {
    return { ok: false, error: 'Invalid boolean wrapper path.' }
  }
  if (!fsSync.existsSync(target)) {
    return { ok: false, error: 'The boolean wrapper file is no longer on disk.' }
  }
  if (isHeadlessWindow) {
    return { ok: true, filePath: target, headless: true }
  }
  const openError = await shell.openPath(target)
  if (openError) {
    shell.showItemInFolder(target)
  }
  return { ok: true, filePath: target }
})

ipcMain.handle('assembly:readProject', async (_event, filePath) => {
  if (!filePath || typeof filePath !== 'string') return { error: 'Project path is required.' }
  const opened = await openAssemblyProjectFile(filePath)
  if (opened.error) return { error: opened.error }
  return { type: 'project', filePath, name: path.basename(filePath), ...opened }
})

ipcMain.handle('assembly:buildPart', async (_event, { part, projectPath = null } = {}) => {
  const projectDir = projectPath ? path.dirname(projectPath) : null
  const openscadVersion = getOpenScadResolution().version || null
  const result = await buildAssemblyProjectPart({
    part,
    projectDir,
    openscadVersion,
    renderScad: (options) => renderScadSource({ ...options, trackActiveDesignRender: false }),
  })
  if (!result.ok) return result
  return {
    ok: true,
    stl: Array.from(result.stlBuffer),
    build: result.build,
    dependencies: result.dependencies || [],
    stdout: result.stdout || '',
    stderr: result.stderr || '',
  }
})

ipcMain.handle('assembly:checkStatuses', async (_event, { parts = [], projectPath = null, presentPartIds = [] } = {}) => {
  const projectDir = projectPath ? path.dirname(projectPath) : null
  const presentSet = new Set(Array.isArray(presentPartIds) ? presentPartIds : [])
  const meshes = Object.fromEntries([...presentSet].map((id) => [id, [1]]))
  const partStatuses = await evaluateAssemblyPartStatuses({ parts, projectDir, meshes })
  return { partStatuses }
})

ipcMain.handle('assembly:locateSource', async (_event, { kind = 'any', currentPath = null, projectPath = null } = {}) => {
  const extensions = kind === 'stl' || kind === 'stl-file'
    ? ['stl']
    : kind === 'scad' || kind === 'scad-file' || kind === 'active-render'
      ? ['scad']
      : ['scad', 'stl']
  const defaultDir = (currentPath && fsSync.existsSync(path.dirname(currentPath)))
    ? path.dirname(currentPath)
    : (projectPath && fsSync.existsSync(path.dirname(projectPath)) ? path.dirname(projectPath) : undefined)
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: 'Locate Missing Part Source',
    defaultPath: defaultDir,
    filters: [
      { name: extensions.length === 1 ? `${extensions[0].toUpperCase()} files` : 'Assembly source files', extensions },
      { name: 'All supported files', extensions: ['scad', 'stl'] },
    ],
    properties: ['openFile'],
  })
  if (canceled || filePaths.length === 0) return null
  return { filePath: filePaths[0], name: path.basename(filePaths[0]) }
})

ipcMain.handle('assembly:confirmDiscard', async (_event, { projectName = 'current assembly' } = {}) => {
  const { response } = await dialog.showMessageBox(mainWin, {
    type: 'warning',
    buttons: ['Save', 'Discard', 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    title: 'Unsaved Assembly Changes',
    message: `Save changes to ${projectName} before opening another Assembly?`,
    detail: 'Your unsaved transforms, parameters, or measurements will be lost if you discard them.',
  })
  return response === 0 ? 'save' : response === 1 ? 'discard' : 'cancel'
})

ipcMain.handle('viewport:saveCapture', async (_event, payload = {}) => {
  const { dataUrl = '', preferredDir = null, suggestedName = buildCaptureFileName() } = payload
  const dataMatch = String(dataUrl).match(/^data:image\/png;base64,(.+)$/)
  if (!dataMatch) {
    return { error: 'Invalid PNG capture payload.' }
  }

  let filePath = null
  if (preferredDir && fsSync.existsSync(preferredDir)) {
    filePath = path.join(preferredDir, suggestedName)
  } else {
    const { canceled, filePath: chosenPath } = await dialog.showSaveDialog({
      title: 'Save Render Capture',
      defaultPath: path.join(app.getPath('pictures'), suggestedName),
      filters: [{ name: 'PNG image', extensions: ['png'] }],
    })
    if (canceled || !chosenPath) return null
    filePath = chosenPath
  }

  await fs.writeFile(filePath, Buffer.from(dataMatch[1], 'base64'))
  return { filePath, name: path.basename(filePath) }
})

ipcMain.handle('app:getLaunchContext', () => ({
  mcp: { enabled: isMcpSession },
  releaseScreenshot: {
    enabled: isReleaseScreenshotMode(),
    scadPath: process.env.FORGE3D_RELEASE_SCREENSHOT_SCAD || null,
    outputPath: process.env.FORGE3D_RELEASE_SCREENSHOT_OUTPUT || null,
  },
}))

ipcMain.handle('releaseScreenshot:ready', async (event, payload = {}) => {
  if (!isReleaseScreenshotMode()) return { captured: false, reason: 'not-in-release-screenshot-mode' }
  if (releaseScreenshotSettled) return { captured: false, reason: 'already-settled' }

  const win = BrowserWindow.fromWebContents(event.sender)
  const outputPath = process.env.FORGE3D_RELEASE_SCREENSHOT_OUTPUT
  const delayMs = Number.parseInt(process.env.FORGE3D_RELEASE_SCREENSHOT_DELAY_MS || '900', 10)

  if (!payload.ok) {
    failReleaseScreenshot(`Renderer reported failure: ${payload.error || 'unknown error'}`)
    return { captured: false, reason: 'renderer-failed' }
  }

  if (!win || win.isDestroyed()) {
    failReleaseScreenshot('BrowserWindow is not available')
    return { captured: false, reason: 'window-missing' }
  }

  if (!outputPath) {
    failReleaseScreenshot('FORGE3D_RELEASE_SCREENSHOT_OUTPUT is required')
    return { captured: false, reason: 'output-missing' }
  }

  try {
    await new Promise((resolve) => setTimeout(resolve, Number.isFinite(delayMs) ? delayMs : 900))
    if (releaseScreenshotSettled || win.isDestroyed()) {
      failReleaseScreenshot('BrowserWindow closed before capturePage() ran.')
      return { captured: false, reason: 'window-closed' }
    }
    await fs.mkdir(path.dirname(outputPath), { recursive: true })
    const image = await win.webContents.capturePage()
    if (image.isEmpty()) {
      failReleaseScreenshot('capturePage() returned an empty image.')
      return { captured: false, reason: 'empty-image' }
    }
    const png = image.toPNG()
    if (!png || png.length === 0) {
      failReleaseScreenshot('PNG encoding produced an empty buffer.')
      return { captured: false, reason: 'empty-png' }
    }
    const { width, height } = image.getSize()
    await fs.writeFile(outputPath, png)
    releaseScreenshotSettled = true
    console.log(`[ReleaseScreenshot] Captured ${outputPath} (${width}x${height}, ${png.length} bytes)`)
    app.quit()
    return { captured: true, outputPath, width, height, bytes: png.length }
  } catch (err) {
    failReleaseScreenshot(`Capture failed: ${err.message}`)
    return { captured: false, reason: err.message }
  }
})

ipcMain.handle('system:openExternal', async (_event, url) => {
  if (!isAllowedExternalUrl(url)) return false
  await shell.openExternal(url)
  return true
})

ipcMain.handle('clipboard:readText', () => clipboard.readText())

ipcMain.handle('clipboard:writeText', (_event, text) => {
  clipboard.writeText(String(text ?? ''))
  return true
})

// ── Open a specific file by path (for recent files / workspace) ─────────────
ipcMain.handle('file:openPath', async (_event, filePath) => {
  try {
    const content = await fs.readFile(filePath, 'utf8')
    addRecentFile(filePath)
    buildAppMenu()
    return { filePath, content, name: path.basename(filePath) }
  } catch (err) {
    return { error: err.message }
  }
})

ipcMain.handle('file:readSnapshot', async (_event, filePath) => {
  try {
    const stats = await fs.stat(filePath)
    const content = await fs.readFile(filePath, 'utf8')
    return {
      exists: true,
      filePath,
      name: path.basename(filePath),
      content,
      mtimeMs: stats.mtimeMs,
    }
  } catch (err) {
    return {
      exists: false,
      filePath,
      error: err.message,
    }
  }
})

ipcMain.handle('file:watch', async (_event, filePath) => {
  return watchFilePath(filePath)
})

ipcMain.handle('file:unwatch', async () => {
  stopWatchingFile()
  return { watching: false }
})

// ── Recent files IPC ────────────────────────────────────────────────────────
ipcMain.handle('recentFiles:get', () => {
  const config = loadConfig()
  // Filter out files that no longer exist
  const valid = config.recentFiles.filter(f => fsSync.existsSync(f))
  if (valid.length !== config.recentFiles.length) {
    config.recentFiles = valid
    saveConfig(config)
    buildAppMenu()
  }
  return valid
})

ipcMain.handle('recentFiles:add', (_event, filePath) => {
  const updated = addRecentFile(filePath)
  buildAppMenu()
  return updated
})

ipcMain.handle('recentFiles:clear', () => {
  const config = loadConfig()
  config.recentFiles = []
  saveConfig(config)
  buildAppMenu()
  return []
})

// ── Zoom IPC ────────────────────────────────────────────────────────────────
ipcMain.handle('zoom:get', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  return getWindowZoomFactor(win)
})

ipcMain.handle('zoom:set', (event, zoomFactor) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  return setWindowZoomFactor(win, zoomFactor)
})

ipcMain.handle('zoom:adjust', (event, delta = 0) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  return adjustWindowZoomFactor(win, Number(delta) || 0)
})

// ── Workspace folder IPC ────────────────────────────────────────────────────
ipcMain.handle('workspace:getFolder', () => {
  const config = loadConfig()
  return config.workspaceFolder || null
})

ipcMain.handle('workspace:setFolder', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: 'Select Workspace Folder',
    properties: ['openDirectory'],
  })
  if (canceled || filePaths.length === 0) return null
  const folderPath = filePaths[0]
  console.log('[Workspace] Folder set to:', folderPath)
  const config = loadConfig()
  config.workspaceFolder = folderPath
  saveConfig(config)
  return folderPath
})

async function scanScadFiles(dir, baseDir) {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  let results = []
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') {
      results = results.concat(await scanScadFiles(fullPath, baseDir))
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.scad')) {
      results.push({
        name: entry.name,
        relativePath: path.relative(baseDir, fullPath),
        fullPath,
      })
    }
  }
  return results
}

ipcMain.handle('workspace:listFiles', async () => {
  const config = loadConfig()
  console.log('[Workspace] Listing files in:', config.workspaceFolder)
  if (!config.workspaceFolder) return []
  try {
    const files = await scanScadFiles(config.workspaceFolder, config.workspaceFolder)
    console.log('[Workspace] Found', files.length, 'scad files:', files.map(f => f.name))
    return files.sort((a, b) => a.relativePath.localeCompare(b.relativePath))
  } catch (err) {
    console.warn('[Workspace] Failed to list files:', err.message)
    return []
  }
})

// ── Native OpenSCAD render ────────────────────────────────────────────────────
// An unsaved model has no folder. Resolve its relative paths from the open
// workspace. MCP sessions keep no such folder.
function getUnsavedRenderBaseDir() {
  if (isMcpSession) return null
  const workspaceFolder = loadConfig().workspaceFolder
  if (workspaceFolder && fsSync.existsSync(workspaceFolder)) return workspaceFolder
  return null
}

ipcMain.handle('openscad:render', async (_event, { code, sourceName, sourcePath, requestId, defineOverrides } = {}) => {
  if (isMcpSession) mcpNativeRender = null
  try {
    const renderResult = await renderScadCode(code, {
      sourceName,
      sourcePath,
      baseDir: sourcePath ? null : getUnsavedRenderBaseDir(),
      requestId: requestId || null,
      webContents: _event.sender,
      defineOverrides: Array.isArray(defineOverrides) ? defineOverrides.filter(Boolean) : [],
    })
    if (isMcpSession) mcpNativeRender = { requestId, stlBuffer: renderResult.stlBuffer }
    // The slicer reads this STL: OpenSCAD's own output, not a scene re-export.
    lastDesignRender = { requestId: requestId || null, stlBuffer: renderResult.stlBuffer, sourceName: sourceName || 'model.scad' }
    const allDeps = selectWatchableDependencies(renderResult.dependencies, { exclude: [sourcePath] })
    const hashTargets = [...new Set([sourcePath, ...allDeps].filter(Boolean))]
    const { hashes: sourceHashes } = await hashFiles(hashTargets)
    const openscadVersion = getOpenScadResolution().version || null
    const build = {
      ...(Object.keys(sourceHashes).length > 0 ? { sources: sourceHashes } : {}),
      key: computePartInputKey(sourcePath
        ? { kind: 'scad' }
        : { kind: 'inline-scad', code: typeof code === 'string' ? code : '' }),
      lastGood: sha256Hex(renderResult.stlBuffer),
      ...(openscadVersion ? { openscadVersion } : {}),
    }
    // Return as a plain array so it survives IPC serialization
    return {
      stl: Array.from(renderResult.stlBuffer),
      stdout: renderResult.stdout,
      stderr: renderResult.stderr,
      command: renderResult.command,
      elapsedMs: renderResult.elapsedMs,
      build,
      // The open document has its own watcher; report everything else it read.
      dependencies: allDeps,
    }
  } catch (err) {
    const msg = err.forgeMessage || formatScadFailure(err, { sourceName })
    return {
      error: msg,
      stdout: err.stdout || '',
      stderr: err.stderr || '',
      command: err.command || null,
      exitCode: Number.isInteger(err.code) ? err.code : null,
      debugSourcePath: err.debugSourcePath || null,
      elapsedMs: err.elapsedMs || null,
    }
  }
})

// ── Slicing (the user's installed PrusaSlicer, run as a separate process) ────
let lastDesignRender = null
let slicerLaunch = null
let activeSlice = null
let lastSlice = null

function getSlicerLaunch({ refresh = false } = {}) {
  if (refresh || !slicerLaunch?.command) {
    slicerLaunch = prusaSlicerAdapter.detect({ env: process.env, platform: process.platform })
  }
  return slicerLaunch
}

function getSliceWorkDir() {
  const dir = path.join(app.getPath('temp'), 'forge3d-slice-cache')
  fsSync.mkdirSync(dir, { recursive: true })
  return dir
}

async function writeSliceInputStl(requestId) {
  if (!lastDesignRender?.stlBuffer?.length) throw new Error('Build the model before slicing.')
  if (requestId && lastDesignRender.requestId && lastDesignRender.requestId !== requestId) {
    throw new Error('The model changed since the last build. Build it again, then slice.')
  }
  const baseName = path.basename(lastDesignRender.sourceName).replace(/\.scad$/i, '').replace(/[^\w.-]+/g, '_') || 'model'
  const stlPath = path.join(getSliceWorkDir(), `${baseName}.stl`)
  await fs.writeFile(stlPath, lastDesignRender.stlBuffer)
  return { stlPath, baseName }
}

ipcMain.handle('lsp:getStatus', () => ({ ...lspStatus }))

ipcMain.handle('lsp:detect', async () => {
  const resolution = resolveLspBin()
  return {
    found: Boolean(resolution.path),
    path: resolution.path || null,
    source: resolution.source || null,
    message: resolution.message || null,
  }
})

ipcMain.handle('slicer:detect', async (_event, { refresh = false } = {}) => {
  const launch = getSlicerLaunch({ refresh })
  return {
    id: prusaSlicerAdapter.id,
    name: prusaSlicerAdapter.name,
    found: Boolean(launch.command),
    path: launch.command || null,
    version: launch.version || null,
    message: launch.message || null,
  }
})

ipcMain.handle('slicer:slice', async (event, { requestId = null, profile = {} } = {}) => {
  activeSlice?.cancel?.()
  const session = { cancel: null }
  activeSlice = session
  try {
    const launch = getSlicerLaunch()
    if (!launch.command) return { error: launch.message || 'PrusaSlicer not found.', notFound: true }
    const { stlPath, baseName } = await writeSliceInputStl(requestId)
    const result = await prusaSlicerAdapter.slice({
      launch,
      profile,
      stlPath,
      workDir: getSliceWorkDir(),
      env: buildStableChildProcessEnv(),
      onChild: ({ cancel }) => { session.cancel = cancel },
      onProgress: (progress) => {
        if (!event.sender.isDestroyed()) event.sender.send('slicer:progress', progress)
      },
    })
    lastSlice = { gcodePath: result.gcodePath, baseName, savedPath: null }
    return {
      ok: true,
      stats: result.stats,
      toolpath: result.toolpath,
      warnings: result.warnings,
      bed: result.bed,
      bedCenter: result.bedCenter,
      gcodeBytes: result.gcodeBytes,
      command: result.command,
      elapsedMs: result.elapsedMs,
      slicerVersion: launch.version || null,
    }
  } catch (err) {
    return { error: err.message || String(err), cancelled: Boolean(err.cancelled), command: err.command || null }
  } finally {
    if (activeSlice === session) activeSlice = null
  }
})

ipcMain.handle('slicer:cancel', async () => {
  if (!activeSlice?.cancel) return false
  activeSlice.cancel()
  return true
})

// Copies the sliced file; the G-code never passes through the renderer.
ipcMain.handle('slicer:saveGcode', async (_event, { suggestedName, sourcePath } = {}) => {
  if (!lastSlice?.gcodePath || !fsSync.existsSync(lastSlice.gcodePath)) throw new Error('Slice the model before saving G-code.')
  const { canceled, filePath } = await dialog.showSaveDialog({
    title: 'Save print G-code',
    defaultPath: exportDefaultPath(suggestedName || `${lastSlice.baseName}.gcode`, sourcePath),
    filters: [{ name: 'G-code files', extensions: ['gcode'] }],
  })
  if (canceled || !filePath) return null
  await fs.copyFile(lastSlice.gcodePath, filePath)
  lastSlice.savedPath = filePath
  return { filePath, name: path.basename(filePath) }
})

// Only ever reveals the file the last save wrote.
ipcMain.handle('slicer:revealSaved', async () => {
  if (!lastSlice?.savedPath || !fsSync.existsSync(lastSlice.savedPath)) return false
  shell.showItemInFolder(lastSlice.savedPath)
  return true
})

ipcMain.handle('slicer:openInApp', async (_event, { requestId = null } = {}) => {
  try {
    const launch = getSlicerLaunch()
    if (!launch.command) return { error: launch.message || 'PrusaSlicer not found.', notFound: true }
    const { stlPath } = await writeSliceInputStl(requestId)
    prusaSlicerAdapter.openInApp({ launch, stlPath })
    return { ok: true }
  } catch (err) {
    return { error: err.message || String(err) }
  }
})

ipcMain.handle('openscad:cancel', async (_event, { requestId } = {}) => {
  if (!activeOpenScadRender) return { cancelled: false, reason: 'no-active-render' }
  if (requestId && activeOpenScadRender.requestId && activeOpenScadRender.requestId !== requestId) {
    return { cancelled: false, reason: 'request-mismatch' }
  }

  activeOpenScadRender.cancelled = true
  activeOpenScadRender.cancelReason = 'user'
  try {
    activeOpenScadRender.child.kill()
    return { cancelled: true }
  } catch (err) {
    return { cancelled: false, reason: err.message }
  }
})

// ── Dependency watching ─────────────────────────────────────────────────────
// Files the last render read (libraries, imported meshes). A change rebuilds
// the model even though the open document itself did not change.
const MAX_WATCHED_DEPENDENCIES = 500
const dependencyWatcher = createDependencyWatcher({
  onChange: (payload) => safeSendToWindow(mainWin, 'file:dependencyChanged', payload),
})

ipcMain.handle('deps:watch', (_event, paths) => {
  const valid = Array.isArray(paths)
    ? paths.filter((entry) => typeof entry === 'string' && path.isAbsolute(entry)).slice(0, MAX_WATCHED_DEPENDENCIES)
    : []
  return { watching: dependencyWatcher.set(valid) }
})

// ── Assembly Project & source file watching ──────────────────────────────────
const lastSavedAssemblyProjects = new Map()
const assemblyProjectWatcher = createDependencyWatcher({
  onChange: async (payload) => {
    if (!payload?.filePath) return
    if (payload.exists !== false) {
      const recent = lastSavedAssemblyProjects.get(payload.filePath)
      if (recent && Date.now() - recent.atMs < 2500) {
        try {
          const currentHash = sha256Hex(await fs.readFile(payload.filePath))
          if (currentHash === recent.contentHash) return
        } catch (_) {}
      }
    }
    safeSendToWindow(mainWin, 'assembly:projectChanged', payload)
  },
})

const assemblySourcesWatcher = createDependencyWatcher({
  onChange: (payload) => safeSendToWindow(mainWin, 'assembly:sourceChanged', payload),
})

ipcMain.handle('assembly:watchProject', (_event, filePath) => {
  if (!filePath || typeof filePath !== 'string' || !path.isAbsolute(filePath)) {
    return { watching: assemblyProjectWatcher.set([]) }
  }
  return { watching: assemblyProjectWatcher.set([filePath]) }
})

ipcMain.handle('assembly:unwatchProject', () => {
  assemblyProjectWatcher.set([])
  return { watching: [] }
})

ipcMain.handle('assembly:watchSources', (_event, paths) => {
  const valid = Array.isArray(paths)
    ? paths.filter((entry) => typeof entry === 'string' && path.isAbsolute(entry)).slice(0, MAX_WATCHED_DEPENDENCIES)
    : []
  return { watching: assemblySourcesWatcher.set(valid) }
})

// ── App lifecycle ─────────────────────────────────────────────────────────────
app.whenReady().then(async () => {
  if (mcpShuttingDown) return
  // No Dock icon and no activation on macOS: the session never takes focus.
  if (isHeadlessWindow && process.platform === 'darwin') app.setActivationPolicy('accessory')
  else setDevelopmentDockIcon({ app, appRoot: path.join(__dirname, '..') })
  await maybeGenerateStartPreviewsOnStartup()
  if (mcpShuttingDown) return
  createWindow()
})

app.on('window-all-closed', () => {
  stopWatchingFile()
  if (lspProcess) { lspProcess.kill(); lspProcess = null }
  dependencyWatcher.close()
  assemblyProjectWatcher.close()
  assemblySourcesWatcher.close()
  if (process.platform !== 'darwin' || isMcpSession || isReleaseScreenshotMode() || isHeadlessWindow) app.quit()
})

app.on('will-quit', () => {
})

app.on('before-quit', () => {
  activeSlice?.cancel?.()
  if (activeOpenScadRender) {
    activeOpenScadRender.cancelled = true
    activeOpenScadRender.child.kill()
  }
  if (activeAssemblyBoolean) {
    activeAssemblyBoolean.cancelled = true
    activeAssemblyBoolean.cancelReason = 'user'
    try { activeAssemblyBoolean.child.kill() } catch (_) {}
  }
  for (const session of activeAssemblyRenders) {
    session.cancelled = true
    try { session.child.kill() } catch (_) {}
  }
  activeAssemblyRenders.clear()
})

app.on('activate', () => {
  if (isMcpSession || mcpShuttingDown || isReleaseScreenshotMode() || isHeadlessWindow) return
  if (BrowserWindow.getAllWindows().length === 0) createWindow()
})
