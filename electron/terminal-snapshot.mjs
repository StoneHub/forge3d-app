import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

const DEFAULT_SNAPSHOT_NAME = 'untitled.scad'
const RESERVED_WINDOWS_NAMES = /^(con|prn|aux|nul|com\d|lpt\d)$/i

// Turn a document name into a single safe file name on every platform.
export function toSnapshotFileName(name) {
  // posix: win32 basename would read a leading 'a:' as a drive letter
  const base = path.posix.basename(String(name || '').replace(/\\/g, '/'))
  let stem = base.replace(/\.scad$/i, '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/, '')
    .trim()
  if (!stem || /^\.+$/.test(stem)) return DEFAULT_SNAPSHOT_NAME
  // Windows reserves these names with any extension too (CON.txt.scad).
  if (RESERVED_WINDOWS_NAMES.test(stem.split('.')[0])) stem = `_${stem}`
  return `${stem.slice(0, 120)}.scad`
}

// A directory owned by this app session. The terminal opens here when the
// active model has no folder on disk, and it holds only the current snapshot.
export function createTerminalSnapshotStore({ baseDir }) {
  let dir = null

  function getDir() {
    if (!dir) {
      dir = path.join(baseDir, `forge3d-terminal-${randomUUID()}`)
      fs.mkdirSync(dir, { recursive: true })
    }
    return dir
  }

  // Replace the snapshot with `code`, removing any snapshot of another document
  // so the folder never shows stale source. Writes through a temp file so a
  // reader never sees a half-written model.
  function write({ name, code }) {
    const targetDir = getDir()
    const fileName = toSnapshotFileName(name)
    const filePath = path.join(targetDir, fileName)
    const tempPath = path.join(targetDir, `.${fileName}.${randomUUID()}.tmp`)
    fs.writeFileSync(tempPath, String(code ?? ''), 'utf8')
    fs.renameSync(tempPath, filePath)
    for (const entry of fs.readdirSync(targetDir)) {
      if (entry !== fileName && /\.scad$/i.test(entry)) {
        fs.rmSync(path.join(targetDir, entry), { force: true })
      }
    }
    return { dir: targetDir, filePath }
  }

  // Update the snapshot only if the terminal folder already exists; renders of
  // unsaved models should not create folders nobody asked for.
  function sync(snapshot) {
    if (!dir) return null
    return write(snapshot)
  }

  function dispose() {
    if (!dir) return
    fs.rmSync(dir, { recursive: true, force: true })
    dir = null
  }

  return {
    get dir() { return dir },
    write,
    sync,
    dispose,
  }
}
