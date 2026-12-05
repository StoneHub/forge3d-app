import fs from 'node:fs/promises'
import path from 'node:path'
import { canonicalPath } from './openscad-deps.mjs'

export function formatScadFailure(error, { inputPath, sourceName = 'Current buffer' } = {}) {
  return [...new Set([error.stderr, error.stdout, error.message]
    .filter(Boolean)
    .map((value) => {
      return nameStdinSource(String(value), inputPath, sourceName).trim()
    }))].join('\n') || 'OpenSCAD render failed.'
}

// OpenSCAD names a source read from stdin `<stdin>`, and a generated input by
// its scratch path; show the document's name instead.
export function nameStdinSource(text, inputPath, sourceName) {
  let named = String(text ?? '').split('<stdin>').join(sourceName)
  if (inputPath) named = named.split(inputPath).join(sourceName).split(path.basename(inputPath)).join(sourceName)
  return named
}

// Design buffers and source-file imports share the same native result contract.
// Only generated inputs are disposable; imported source files are never removed.
export function createScadSourceRenderer({ renderInput, createPaths }) {
  // baseDir: where relative paths resolve for a buffer with no file of its own.
  return async function renderSource({ code, sourcePath = null, sourceName = 'Current buffer', baseDir = null, ...options }) {
    const isBuffer = typeof code === 'string'
    if (!isBuffer && !sourcePath) throw new Error('A SCAD source path or code buffer is required.')
    const paths = createPaths()
    const inputPath = isBuffer ? paths.inputPath : sourcePath
    const outputPath = paths.outputPath
    const startedAt = Date.now()
    let succeeded = false

    try {
      // The generated copy stays on disk for the debug-source action.
      if (isBuffer) await fs.writeFile(inputPath, code, 'utf8')
      const cwd = sourcePath
        ? (!sourcePath.includes('.asar') ? path.dirname(sourcePath) : undefined)
        : (isBuffer && baseDir ? baseDir : undefined)
      const result = await renderInput(inputPath, outputPath, {
        ...options,
        cwd,
        removeInput: false,
        // A saved document's buffer is piped through stdin with its folder as
        // the working directory. OpenSCAD resolves import() and surface()
        // relative to the file that calls them, which for the scratch copy
        // was the render cache, so relative meshes were silently dropped.
        ...(isBuffer && cwd ? { stdinCode: code } : {}),
      })
      if (!Buffer.isBuffer(result?.stlBuffer) || result.stlBuffer.length === 0) {
        throw new Error('OpenSCAD returned no STL geometry.')
      }
      succeeded = true
      // A buffer render reads a generated copy; that copy is not a dependency.
      const generatedInput = isBuffer ? canonicalPath(inputPath) : null
      return {
        ...result,
        stdout: nameStdinSource(result.stdout, null, sourceName),
        stderr: nameStdinSource(result.stderr, null, sourceName),
        dependencies: (result.dependencies || []).filter((entry) => canonicalPath(entry) !== generatedInput),
        source: { kind: isBuffer ? 'active-render' : 'scad-file', filePath: sourcePath },
        sourceName,
        debugSourcePath: null,
        elapsedMs: Date.now() - startedAt,
      }
    } catch (error) {
      error.forgeMessage = formatScadFailure(error, { inputPath, sourceName })
      error.debugSourcePath = inputPath
      error.elapsedMs = Date.now() - startedAt
      throw error
    } finally {
      await fs.unlink(outputPath).catch(() => {})
      // Keep failed generated input for the existing debug-source action.
      if (isBuffer && succeeded) await fs.unlink(inputPath).catch(() => {})
    }
  }
}
