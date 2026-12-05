import fs from 'node:fs'
import path from 'node:path'

// Parse the Makefile-style file OpenSCAD writes with `-d`:
//   /out/model.stl: \
//   	/models/lib/bolt\ lib.scad \
//   	/models/part.stl
// Spaces in paths are escaped as `\ `. A Windows drive colon (`C:/`) is not the
// target separator; the target ends at the first colon followed by whitespace.
export function parseDependencyFile(text) {
  const joined = String(text || '').replace(/\r\n/g, '\n').replace(/\\\n/g, ' ')
  const separator = joined.search(/:(\s|$)/)
  if (separator < 0) return []
  const body = joined.slice(separator + 1)

  const paths = []
  let current = ''
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index]
    const next = body[index + 1]
    if (char === '\\' && (next === ' ' || next === '#' || next === '\t')) {
      current += next
      index += 1
    } else if (char === '$' && next === '$') {
      current += '$'
      index += 1
    } else if (/\s/.test(char)) {
      if (current) paths.push(current)
      current = ''
    } else {
      current += char
    }
  }
  if (current) paths.push(current)
  return [...new Set(paths)]
}

// Compare by real path: macOS temp folders are reported as /private/var/...
export function canonicalPath(entry) {
  try {
    return fs.realpathSync.native(entry)
  } catch (_) {
    return path.resolve(entry)
  }
}

// Files a render read, minus the generated input and the open document, which
// is watched separately. Only files that exist can be watched.
export function selectWatchableDependencies(paths, { exclude = [], exists = fs.existsSync } = {}) {
  const excluded = new Set(exclude.filter(Boolean).map(canonicalPath))
  const seen = new Set()
  const result = []
  for (const entry of paths || []) {
    if (!entry) continue
    const resolved = canonicalPath(entry)
    if (excluded.has(resolved) || seen.has(resolved) || !exists(resolved)) continue
    seen.add(resolved)
    result.push(resolved)
  }
  return result
}

// Watches a set of files and reports each change once, after a short quiet
// period. Editors and agents often replace a file rather than write into it,
// which ends an fs.watch handle, so each watcher re-arms after every event.
export function createDependencyWatcher({ onChange, debounceMs = 150, watch = fs.watch, exists = fs.existsSync } = {}) {
  const watchers = new Map()
  const timers = new Map()

  // A missing file is watched through its folder, so recreating it (an agent
  // restoring a library it deleted) still triggers a rebuild.
  function arm(filePath) {
    const present = exists(filePath)
    const target = present ? filePath : path.dirname(filePath)
    const name = path.basename(filePath)
    try {
      const handle = watch(target, { persistent: false }, (_eventType, changed) => {
        if (present || !changed || String(changed) === name) schedule(filePath)
      })
      handle.on?.('error', () => schedule(filePath))
      watchers.set(filePath, handle)
    } catch (_) {
      watchers.set(filePath, null)
    }
  }

  function disarm(filePath) {
    try { watchers.get(filePath)?.close() } catch (_) {}
    watchers.delete(filePath)
    clearTimeout(timers.get(filePath))
    timers.delete(filePath)
  }

  function schedule(filePath) {
    if (!watchers.has(filePath)) return
    clearTimeout(timers.get(filePath))
    timers.set(filePath, setTimeout(() => {
      timers.delete(filePath)
      if (!watchers.has(filePath)) return
      const present = exists(filePath)
      try { watchers.get(filePath)?.close() } catch (_) {}
      arm(filePath)
      onChange?.({ filePath, exists: present })
    }, debounceMs))
  }

  function set(paths = []) {
    const next = new Set(paths)
    for (const filePath of [...watchers.keys()]) {
      if (!next.has(filePath)) disarm(filePath)
    }
    for (const filePath of next) {
      if (!watchers.has(filePath) || watchers.get(filePath) === null) arm(filePath)
    }
    return [...watchers.keys()]
  }

  function close() {
    for (const filePath of [...watchers.keys()]) disarm(filePath)
  }

  return { set, close, get paths() { return [...watchers.keys()] } }
}
