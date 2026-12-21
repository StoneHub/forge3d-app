const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('forgeAPI', {
  // Narrow model bridge; main installs these handlers only for a transient
  // child session with an inherited IPC channel. No eval or generic IPC API.
  onMcpRequest: (callback) => {
    const handler = (_event, request) => callback(request)
    ipcRenderer.on('mcp:request', handler)
    return () => ipcRenderer.removeListener('mcp:request', handler)
  },
  respondToMcp: (response) => ipcRenderer.send('mcp:response', response),
  notifyMcpReady: () => ipcRenderer.send('mcp:ready'),
  // File dialogs
  onMenuAction: (callback) => {
    const handler = (_event, action) => callback(action)
    ipcRenderer.on('menu-action', handler)
    return () => ipcRenderer.removeListener('menu-action', handler)
  },
  openFile: () => ipcRenderer.invoke('dialog:openFile'),
  saveFile: (payload) => ipcRenderer.invoke('dialog:saveFile', payload),
  saveStlFile: (payload) => ipcRenderer.invoke('dialog:saveStlFile', payload),
  saveGcodeFile: (payload) => ipcRenderer.invoke('dialog:saveGcodeFile', payload),
  openFilePath: (filePath) => ipcRenderer.invoke('file:openPath', filePath),
  readFileSnapshot: (filePath) => ipcRenderer.invoke('file:readSnapshot', filePath),
  watchFile: (filePath) => ipcRenderer.invoke('file:watch', filePath),
  unwatchFile: () => ipcRenderer.invoke('file:unwatch'),
  importAssemblyPart: (options) => ipcRenderer.invoke('assembly:importPart', options),
  openAssemblyScene: () => ipcRenderer.invoke('assembly:openScene'),
  readAssemblyProject: (filePath) => ipcRenderer.invoke('assembly:readProject', filePath),
  saveAssemblyProject: (payload) => ipcRenderer.invoke('assembly:saveProject', payload),
  runAssemblyBoolean: (payload) => ipcRenderer.invoke('assembly:runBoolean', payload),
  cancelAssemblyBoolean: (requestId) => ipcRenderer.invoke('assembly:cancelBoolean', { requestId }),
  openBooleanWrapper: (wrapperPath) => ipcRenderer.invoke('assembly:openBooleanWrapper', { wrapperPath }),
  buildAssemblyPart: (payload) => ipcRenderer.invoke('assembly:buildPart', payload),
  checkAssemblyPartStatuses: (payload) => ipcRenderer.invoke('assembly:checkStatuses', payload),
  locateAssemblyPartSource: (payload) => ipcRenderer.invoke('assembly:locateSource', payload),
  confirmAssemblyDiscard: (payload) => ipcRenderer.invoke('assembly:confirmDiscard', payload),
  watchAssemblyProject: (filePath) => ipcRenderer.invoke('assembly:watchProject', filePath),
  unwatchAssemblyProject: () => ipcRenderer.invoke('assembly:unwatchProject'),
  watchAssemblySources: (paths) => ipcRenderer.invoke('assembly:watchSources', paths),
  onAssemblyProjectChanged: (cb) => {
    const handler = (_event, payload) => cb(payload)
    ipcRenderer.on('assembly:projectChanged', handler)
    return () => ipcRenderer.removeListener('assembly:projectChanged', handler)
  },
  onAssemblySourceChanged: (cb) => {
    const handler = (_event, payload) => cb(payload)
    ipcRenderer.on('assembly:sourceChanged', handler)
    return () => ipcRenderer.removeListener('assembly:sourceChanged', handler)
  },

  // Zoom controls
  getZoomFactor: () => ipcRenderer.invoke('zoom:get'),
  setZoomFactor: (factor) => ipcRenderer.invoke('zoom:set', factor),
  adjustZoomFactor: (delta) => ipcRenderer.invoke('zoom:adjust', delta),
  onZoomChanged: (cb) => {
    const handler = (_event, zoomFactor) => cb(zoomFactor)
    ipcRenderer.on('zoom:changed', handler)
    return () => ipcRenderer.removeListener('zoom:changed', handler)
  },

  // Recent files
  getRecentFiles: () => ipcRenderer.invoke('recentFiles:get'),
  addRecentFile: (filePath) => ipcRenderer.invoke('recentFiles:add', filePath),
  clearRecentFiles: () => ipcRenderer.invoke('recentFiles:clear'),

  // Workspace folder
  getWorkspaceFolder: () => ipcRenderer.invoke('workspace:getFolder'),
  setWorkspaceFolder: () => ipcRenderer.invoke('workspace:setFolder'),
  listWorkspaceFiles: () => ipcRenderer.invoke('workspace:listFiles'),

  // Native OpenSCAD render (Electron-only)
  renderOpenSCAD: (code, options = {}) => ipcRenderer.invoke('openscad:render', { code, ...options }),
  cancelOpenScadRender: (requestId) => ipcRenderer.invoke('openscad:cancel', { requestId }),
  onOpenScadProgress: (cb) => {
    const handler = (_event, payload) => cb(payload)
    ipcRenderer.on('openscad:progress', handler)
    return () => ipcRenderer.removeListener('openscad:progress', handler)
  },

  // Language Server Protocol status
  detectLsp: () => ipcRenderer.invoke('lsp:detect'),
  getLspStatus: () => ipcRenderer.invoke('lsp:getStatus'),
  onLspStatus: (cb) => {
    const handler = (_event, status) => cb(status)
    ipcRenderer.on('lsp:status', handler)
    return () => ipcRenderer.removeListener('lsp:status', handler)
  },

  // Slicing with the installed PrusaSlicer (Electron-only)
  detectSlicer: (options) => ipcRenderer.invoke('slicer:detect', options),
  sliceModel: (payload) => ipcRenderer.invoke('slicer:slice', payload),
  cancelSlice: () => ipcRenderer.invoke('slicer:cancel'),
  saveSlicedGcode: (payload) => ipcRenderer.invoke('slicer:saveGcode', payload),
  revealSavedGcode: () => ipcRenderer.invoke('slicer:revealSaved'),
  openInSlicer: (payload) => ipcRenderer.invoke('slicer:openInApp', payload),
  onSliceProgress: (cb) => {
    const handler = (_event, payload) => cb(payload)
    ipcRenderer.on('slicer:progress', handler)
    return () => ipcRenderer.removeListener('slicer:progress', handler)
  },

  // LSP bridge (Electron-only)
  lspSend: (msg) => ipcRenderer.send('lsp-send', msg),
  onLspReceive: (cb) => {
    const handler = (_event, msg) => cb(msg)
    ipcRenderer.on('lsp-recv', handler)
    return () => ipcRenderer.removeListener('lsp-recv', handler)
  },

  // Files the last render read; changes arrive as file:dependencyChanged.
  watchDependencies: (paths) => ipcRenderer.invoke('deps:watch', paths),
  onDependencyChanged: (cb) => {
    const handler = (_event, payload) => cb(payload)
    ipcRenderer.on('file:dependencyChanged', handler)
    return () => ipcRenderer.removeListener('file:dependencyChanged', handler)
  },

  // Viewport capture
  saveViewportCapture: (payload) => ipcRenderer.invoke('viewport:saveCapture', payload),
  getLaunchContext: () => ipcRenderer.invoke('app:getLaunchContext'),
  notifyReleaseScreenshotReady: (payload) => ipcRenderer.invoke('releaseScreenshot:ready', payload),

  // System helpers
  openExternalUrl: (url) => ipcRenderer.invoke('system:openExternal', url),

  // Clipboard helpers (via main-process IPC so sandboxed preloads work in Electron 33)
  readClipboardText: () => ipcRenderer.invoke('clipboard:readText'),
  writeClipboardText: (text) => ipcRenderer.invoke('clipboard:writeText', text || ''),

  // File sync events
  onFileChanged: (cb) => {
    const handler = (_event, payload) => cb(payload)
    ipcRenderer.on('file:changed', handler)
    return () => ipcRenderer.removeListener('file:changed', handler)
  },
})
