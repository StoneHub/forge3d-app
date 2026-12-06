import { app, BrowserWindow, Menu, dialog, ipcMain, shell } from 'electron'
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
import { createTerminalSnapshotStore } from './terminal-snapshot.mjs'
import { createDependencyWatcher, parseDependencyFile, selectWatchableDependencies } from './openscad-deps.mjs'
import { PROJECT_EXTENSION, openAssemblyProjectFile, saveAssemblyProjectFile } from './assembly-project-io.mjs'
import { prusaSlicerAdapter } from './slicer-prusa.mjs'

// ── node-pty import (with fallback) ─────────────────────────────────────────
let pty = null
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const isDev = !app.isPackaged
const isMcpSession = process.env.FORGE3D_MCP_CHILD === '1' && typeof process.send === 'function'
// Headless MCP: the window never shows or takes focus, but still draws, so
// viewport capture keeps working while someone uses the computer.
const isMcpHeadless = isMcpSession && process.env.FORGE3D_MCP_HEADLESS === '1'
const mcpSessionRoot = isMcpSession ? fsSync.mkdtempSync(path.join(os.tmpdir(), 'forge3d-mcp-')) : null
if (isMcpSession) app.setPath('userData', path.join(mcpSessionRoot, 'profile'))
if (isDev && !isMcpSession) await import('@dev-feedback/electron/register')
let mcpNativeRender = null
const mcpBridge = isMcpSession ? installMcpBridge({
  ipcMain,
  getWindow: () => mainWin,
  sessionRoot: mcpSessionRoot,
  getNativeRender: () => mcpNativeRender,
  shutdown: () => app.quit(),
}) : null

// ── OpenSCAD native binary ──────────────────────────────────────────────────
const OPENSCAD_RENDER_TIMEOUT_MS = 5 * 60 * 1000

// ── Config (userData JSON) ──────────────────────────────────────────────────
const CONFIG_PATH = path.join(app.getPath('userData'), 'forge3d-config.json')
const MAX_RECENT_FILES = 10
const ZOOM_MIN = 0.5
const ZOOM_MAX = 2.5
const ZOOM_STEP = 0.1

function isReleaseScreenshotMode() {
  return process.env.FORGE3D_RELEASE_SCREENSHOT === '1'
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
  if (!isDev || isMcpSession) return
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

function getLspBinaryPath() {
  if (process.platform !== 'win32') return null
  return isDev
    ? path.join(__dirname, 'bin', 'openscad-language-server.exe')
    : path.join(process.resourcesPath, 'bin', 'openscad-language-server.exe')
}

function spawnLSP(win) {
  const lspBin = getLspBinaryPath()

  if (!lspBin) {
    console.warn(`[LSP] Disabled on unsupported platform: ${process.platform}/${process.arch}`)
    return
  }

  if (!fsSync.existsSync(lspBin)) {
    console.warn('[LSP] Binary not found:', lspBin)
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
    })
    lspProcess.on('exit', (code) => { console.log('[LSP] exited with code', code); lspProcess = null })

    if (!lspIpcRegistered) {
      ipcMain.on('lsp-send', (_event, msg) => {
        if (!lspProcess?.stdin?.writable) return
        const body = JSON.stringify(msg)
        lspProcess.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`)
      })
      lspIpcRegistered = true
    }

    console.log('[LSP] started PID', lspProcess.pid)
  } catch (err) {
    console.warn('[LSP] failed to spawn:', err.message)
  }
}

// ── Dynamic menu builder ────────────────────────────────────────────────────
let mainWin = null
let activeFileWatcher = null
let activeWatchedFilePath = null
let activeFileWatchTimer = null
let activeOpenScadRender = null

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
    backgroundColor: '#13141f',
    icon: windowIcon,
    autoHideMenuBar: true,
    ...(isMcpHeadless ? { show: false, paintWhenInitiallyHidden: true } : {}),
    ...(process.platform === 'win32'
      ? {
          titleBarStyle: 'hidden',
          titleBarOverlay: {
            color: '#1e1f30',
            symbolColor: '#c7cbda',
            height: 42,
          },
        }
      : {}),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.cjs'),
      // A hidden window is otherwise throttled and stops animation frames.
      ...(isMcpHeadless ? { backgroundThrottling: false } : {}),
    },
  })

  mainWin = win
  mcpBridge?.watchWindow(win)
  if (isMcpSession) {
    win.setTitle('Forge3D · isolated MCP session')
    win.on('page-title-updated', (event) => event.preventDefault())
  }
  buildAppMenu()
  win.setMenuBarVisibility(false)
  setWindowZoomFactor(win, initialZoom, { persist: false, notify: false })

  const useDevServer = isDev && !isReleaseScreenshotMode() && !isMcpSession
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

async function renderScadInput(inputPath, outputPath, { removeInput = false, cwd = undefined, requestId = null, webContents = null, defineOverrides = [], stdinCode = null } = {}) {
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
      activeOpenScadRender = renderSession

      const finish = async (handler) => {
        if (activeOpenScadRender === renderSession) {
          activeOpenScadRender = null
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
        emitOpenScadProgress(webContents, {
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
      }, OPENSCAD_RENDER_TIMEOUT_MS)

      emitOpenScadProgress(webContents, {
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
                : `OpenSCAD render timed out after ${Math.round(OPENSCAD_RENDER_TIMEOUT_MS / 1000)}s.`,
            )
            err.code = Number.isInteger(code) ? code : null
            err.signal = signal || null
            err.stdout = stdout
            err.stderr = stderr
            err.command = command
            err.debugSourcePath = inputPath
            err.elapsedMs = Date.now() - startedAt
            emitOpenScadProgress(webContents, {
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
            emitOpenScadProgress(webContents, {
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
          emitOpenScadProgress(webContents, {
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
    if (activeOpenScadRender?.requestId === requestId) {
      activeOpenScadRender = null
    }
    throw err
  }
}

const renderScadSource = createScadSourceRenderer({
  renderInput: renderScadInput,
  createPaths: buildRenderPaths,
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

    if (extension === '.stl') {
      stlBuffer = await fs.readFile(filePath)
      sourceKind = 'stl-file'
    } else if (extension === '.scad') {
      const rendered = await renderScadSource({ sourcePath: filePath, sourceName: path.basename(filePath) })
      stlBuffer = rendered.stlBuffer
      sourceKind = 'scad-file'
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
    return await saveAssemblyProjectFile({ filePath, doc, meshes })
  } catch (err) {
    return { error: err.message }
  }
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

  const win = BrowserWindow.fromWebContents(event.sender)
  const outputPath = process.env.FORGE3D_RELEASE_SCREENSHOT_OUTPUT
  const delayMs = Number.parseInt(process.env.FORGE3D_RELEASE_SCREENSHOT_DELAY_MS || '900', 10)

  if (!payload.ok) {
    console.error('[ReleaseScreenshot] Renderer reported failure:', payload.error || 'unknown error')
    app.exit(1)
    return { captured: false, reason: 'renderer-failed' }
  }

  if (!win || win.isDestroyed()) {
    console.error('[ReleaseScreenshot] BrowserWindow is not available')
    app.exit(1)
    return { captured: false, reason: 'window-missing' }
  }

  if (!outputPath) {
    console.error('[ReleaseScreenshot] FORGE3D_RELEASE_SCREENSHOT_OUTPUT is required')
    app.exit(1)
    return { captured: false, reason: 'output-missing' }
  }

  try {
    await new Promise((resolve) => setTimeout(resolve, Number.isFinite(delayMs) ? delayMs : 900))
    await fs.mkdir(path.dirname(outputPath), { recursive: true })
    const image = await win.webContents.capturePage()
    await fs.writeFile(outputPath, image.toPNG())
    console.log('[ReleaseScreenshot] Captured', outputPath)
    app.quit()
    return { captured: true, outputPath }
  } catch (err) {
    console.error('[ReleaseScreenshot] Capture failed:', err.message)
    app.exit(1)
    return { captured: false, reason: err.message }
  }
})

ipcMain.handle('system:openExternal', async (_event, url) => {
  if (!isAllowedExternalUrl(url)) return false
  await shell.openExternal(url)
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
// workspace, else from the folder its terminal opened in (where an agent
// working in that terminal writes files). MCP sessions keep no such folder.
function getUnsavedRenderBaseDir() {
  if (isMcpSession) return null
  const workspaceFolder = loadConfig().workspaceFolder
  if (workspaceFolder && fsSync.existsSync(workspaceFolder)) return workspaceFolder
  const snapshotDir = terminalSnapshots?.dir
  return snapshotDir && fsSync.existsSync(snapshotDir) ? snapshotDir : null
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
    // Return as a plain array so it survives IPC serialization
    return {
      stl: Array.from(renderResult.stlBuffer),
      stdout: renderResult.stdout,
      stderr: renderResult.stderr,
      command: renderResult.command,
      elapsedMs: renderResult.elapsedMs,
      // The open document has its own watcher; report everything else it read.
      dependencies: selectWatchableDependencies(renderResult.dependencies, { exclude: [sourcePath] }),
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

// ── Terminal PTY ────────────────────────────────────────────────────────────
let ptyProcess = null
let terminalSessionId = 0
let terminalState = {
  status: 'idle',
  pid: null,
  cwd: null,
  snapshotPath: null,
  shellId: null,
  shellLabel: null,
  shellCommand: null,
  exitCode: null,
  error: null,
}

function emitTerminalState() {
  safeSendToWindow(mainWin, 'terminal:state', terminalState)
}

function resolveCommand(command) {
  if (!command) return null
  if (path.isAbsolute(command)) {
    return fsSync.existsSync(command) ? command : null
  }

  const result = spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', [command], {
    encoding: 'utf8',
    windowsHide: true,
  })

  if (result.status !== 0) return null
  const resolved = result.stdout.split(/\r?\n/).find(Boolean)
  return resolved || null
}

function getShellLabel(command) {
  const normalized = path.basename(command).toLowerCase()
  if (normalized === 'powershell.exe') return 'Windows PowerShell'
  if (normalized === 'pwsh.exe') return 'PowerShell 7'
  if (normalized === 'cmd.exe') return 'Command Prompt'
  if (normalized === 'bash' || normalized === 'bash.exe') return 'Bash'
  if (normalized === 'zsh') return 'Zsh'
  if (normalized === 'sh') return 'Shell'
  return path.basename(command)
}

function getTerminalShells() {
  const envShell = process.env.SHELL
  const candidates = process.platform === 'win32'
    ? [
        { id: 'powershell', command: 'powershell.exe', args: ['-NoLogo'] },
        { id: 'pwsh', command: 'pwsh.exe', args: ['-NoLogo'] },
        { id: 'cmd', command: 'cmd.exe', args: [] },
        { id: 'git-bash', command: 'C:\\Program Files\\Git\\bin\\bash.exe', args: ['--login', '-i'] },
      ]
    : [
        ...(envShell ? [{ id: 'login-shell', command: envShell, args: [] }] : []),
        { id: 'zsh', command: '/bin/zsh', args: [] },
        { id: 'bash', command: '/bin/bash', args: [] },
        { id: 'sh', command: '/bin/sh', args: [] },
      ]

  const seen = new Set()
  return candidates.reduce((shells, candidate) => {
    const resolvedCommand = resolveCommand(candidate.command)
    if (!resolvedCommand || seen.has(resolvedCommand)) return shells
    seen.add(resolvedCommand)
    shells.push({
      id: candidate.id,
      label: getShellLabel(resolvedCommand),
      command: resolvedCommand,
      args: candidate.args || [],
    })
    return shells
  }, [])
}

function getTerminalStateSnapshot() {
  return { ...terminalState }
}

let terminalSnapshots = null

function getTerminalSnapshots() {
  if (!terminalSnapshots) {
    const baseDir = app?.isReady?.() ? app.getPath('temp') : os.tmpdir()
    terminalSnapshots = createTerminalSnapshotStore({ baseDir })
  }
  return terminalSnapshots
}

function isTerminalSnapshot(value) {
  return Boolean(value && typeof value === 'object' && typeof value.code === 'string')
}

function normalizeTerminalCwd(requestedCwd, snapshot = null) {
  if (requestedCwd && fsSync.existsSync(requestedCwd)) return { cwd: requestedCwd, snapshotPath: null }
  if (isTerminalSnapshot(snapshot)) {
    try {
      const { dir, filePath } = getTerminalSnapshots().write(snapshot)
      return { cwd: dir, snapshotPath: filePath }
    } catch (err) {
      console.warn('[Terminal] Could not write the model snapshot:', err.message)
    }
  }
  return { cwd: resolveFallbackTerminalCwd(), snapshotPath: null }
}

function resolveFallbackTerminalCwd() {
  const config = loadConfig()
  if (config.workspaceFolder && fsSync.existsSync(config.workspaceFolder)) return config.workspaceFolder
  return os.homedir()
}

async function ensureNodePty() {
  if (pty) return null
  try {
    pty = await import('node-pty')
    return null
  } catch (err) {
    const error = 'Terminal not available. node-pty failed to load. Try running: npm install --save-optional node-pty'
    console.warn('[Terminal] node-pty not available:', err.message)
    terminalState = {
      ...terminalState,
      status: 'error',
      pid: null,
      error,
    }
    emitTerminalState()
    return error
  }
}

async function spawnTerminalSession(options = {}) {
  const { cwd, forceRestart = false, shellId = null, snapshot = null } = options
  const ptyError = await ensureNodePty()
  if (ptyError) {
    return { error: ptyError, state: getTerminalStateSnapshot() }
  }

  if (ptyProcess && !forceRestart) {
    return { success: true, reused: true, state: getTerminalStateSnapshot() }
  }

  if (ptyProcess && forceRestart) {
    try {
      ptyProcess.kill()
    } catch (_) {}
    ptyProcess = null
  }

  const shells = getTerminalShells()
  const shell = shells.find((candidate) => candidate.id === shellId) || shells[0]
  if (!shell) {
    terminalState = {
      ...terminalState,
      status: 'error',
      pid: null,
      error: 'No supported shell was detected on this system.',
    }
    emitTerminalState()
    return { error: terminalState.error, state: getTerminalStateSnapshot() }
  }

  const sessionId = ++terminalSessionId
  const { cwd: workingDir, snapshotPath } = normalizeTerminalCwd(cwd, snapshot)

  try {
    ptyProcess = pty.spawn(shell.command, shell.args, {
      name: 'xterm-256color',
      cols: 80,
      rows: 24,
      cwd: workingDir,
      env: buildStableChildProcessEnv(),
    })

    terminalState = {
      status: 'running',
      pid: ptyProcess.pid,
      cwd: workingDir,
      snapshotPath,
      shellId: shell.id,
      shellLabel: shell.label,
      shellCommand: shell.command,
      exitCode: null,
      error: null,
    }
    emitTerminalState()

    ptyProcess.onData((data) => {
      if (sessionId !== terminalSessionId) return
      safeSendToWindow(mainWin, 'terminal:data', data)
    })

    ptyProcess.onExit(({ exitCode }) => {
      if (sessionId !== terminalSessionId) return
      console.log('[Terminal] PTY exited with code', exitCode)
      ptyProcess = null
      terminalState = {
        ...terminalState,
        status: 'exited',
        pid: null,
        exitCode,
      }
      emitTerminalState()
    })

    console.log('[Terminal] Spawned PTY PID', ptyProcess.pid, 'in', workingDir)
    return { success: true, reused: false, state: getTerminalStateSnapshot() }
  } catch (err) {
    console.error('[Terminal] Failed to spawn PTY:', err.message)
    terminalState = {
      ...terminalState,
      status: 'error',
      pid: null,
      cwd: workingDir,
      snapshotPath,
      shellId: shell.id,
      shellLabel: shell.label,
      shellCommand: shell.command,
      error: err.message,
    }
    emitTerminalState()
    return { error: err.message, state: getTerminalStateSnapshot() }
  }
}

ipcMain.handle('terminal:listShells', () => {
  const shells = getTerminalShells()
  return { shells, defaultShellId: shells[0]?.id || null }
})

ipcMain.handle('terminal:getState', () => getTerminalStateSnapshot())

ipcMain.handle('terminal:spawn', async (_event, options = {}) => {
  return spawnTerminalSession(options)
})

// Keep the unsaved-model snapshot in step with the code being rendered. This
// never creates the folder; it only updates one a terminal already opened in.
ipcMain.handle('terminal:syncSnapshot', (_event, snapshot) => {
  if (!isTerminalSnapshot(snapshot) || !terminalSnapshots) return null
  try {
    const result = terminalSnapshots.sync(snapshot)
    if (result && terminalState.cwd === result.dir) {
      terminalState = { ...terminalState, snapshotPath: result.filePath }
      emitTerminalState()
    }
    return result
  } catch (err) {
    console.warn('[Terminal] Could not update the model snapshot:', err.message)
    return null
  }
})

ipcMain.handle('terminal:restart', async (_event, options = {}) => {
  return spawnTerminalSession({ ...options, forceRestart: true })
})

ipcMain.handle('terminal:write', (_event, data) => {
  if (ptyProcess) {
    try {
      ptyProcess.write(data)
    } catch (err) {
      console.warn('[Terminal] Write failed:', err.message)
      terminalState = {
        ...terminalState,
        status: 'exited',
        pid: null,
        error: null,
      }
      ptyProcess = null
      emitTerminalState()
    }
  }
})

ipcMain.handle('terminal:resize', (_event, cols, rows) => {
  if (ptyProcess) {
    try {
      ptyProcess.resize(cols, rows)
    } catch (err) {
      console.warn('[Terminal] Resize failed:', err.message)
      terminalState = {
        ...terminalState,
        status: 'exited',
        pid: null,
        error: null,
      }
      ptyProcess = null
      emitTerminalState()
    }
  }
})

ipcMain.handle('terminal:kill', () => {
  if (ptyProcess) {
    try {
      ptyProcess.kill()
    } catch (_) {}
    ptyProcess = null
    terminalState = {
      ...terminalState,
      status: 'exited',
      pid: null,
      exitCode: null,
      error: null,
    }
    emitTerminalState()
  }
  return getTerminalStateSnapshot()
})

// ── App lifecycle ─────────────────────────────────────────────────────────────
app.whenReady().then(async () => {
  // No Dock icon and no activation on macOS: the session never takes focus.
  if (isMcpHeadless && process.platform === 'darwin') app.setActivationPolicy('accessory')
  else setDevelopmentDockIcon({ app, appRoot: path.join(__dirname, '..') })
  await maybeGenerateStartPreviewsOnStartup()
  createWindow()
})

app.on('window-all-closed', () => {
  stopWatchingFile()
  if (lspProcess) { lspProcess.kill(); lspProcess = null }
  if (ptyProcess) { ptyProcess.kill(); ptyProcess = null }
  dependencyWatcher.close()
  if (process.platform !== 'darwin' || isMcpSession) app.quit()
})

app.on('will-quit', () => {
  try {
    terminalSnapshots?.dispose()
  } catch (err) {
    console.warn('[Terminal] Could not remove the model snapshot folder:', err.message)
  }
})

app.on('before-quit', () => {
  activeSlice?.cancel?.()
  if (isMcpSession && activeOpenScadRender) {
    activeOpenScadRender.cancelled = true
    activeOpenScadRender.child.kill()
  }
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow()
})
