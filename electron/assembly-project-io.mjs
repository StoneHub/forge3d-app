import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

// Disk side of the .forge3d Assembly Project (docs/adr/0001-assembly-project-file.md):
// relative paths, source hashes, and the mesh cache beside the project file.

export const PROJECT_EXTENSION = '.forge3d'
export const CACHE_DIR_NAME = '.forge3d-cache'
const HASH_PATTERN = /^[0-9a-f]{64}$/

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

// Relative to the project folder with '/' separators. A path that cannot be
// relative (another Windows drive) stays absolute and is reported.
export function toProjectPath(absolutePath, projectDir) {
  if (!absolutePath) return { value: null, portable: true }
  const relative = path.relative(projectDir, absolutePath)
  if (!relative || path.isAbsolute(relative)) return { value: absolutePath, portable: false }
  return { value: relative.split(path.sep).join('/'), portable: true }
}

export function fromProjectPath(projectPath, projectDir) {
  if (!projectPath) return null
  return path.resolve(projectDir, projectPath)
}

// Viewport meshes are Y-up; the cache holds OpenSCAD's Z-up frame, so a
// cached file is an ordinary STL. (x, y, z)viewport -> (x, -z, y)scad.
export function viewportPositionsToStl(positions) {
  const values = Array.from(positions || [])
  const triangleCount = Math.floor(values.length / 9)
  const buffer = Buffer.alloc(84 + triangleCount * 50)
  buffer.write('Forge3D assembly cache', 0, 'ascii')
  buffer.writeUInt32LE(triangleCount, 80)
  const point = (index) => [values[index], -values[index + 2], values[index + 1]]
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const base = triangle * 9
    const [a, b, c] = [point(base), point(base + 3), point(base + 6)]
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
    const length = Math.hypot(...n) || 1
    let offset = 84 + triangle * 50
    for (const value of [...n.map((entry) => entry / length), ...a, ...b, ...c]) {
      buffer.writeFloatLE(value, offset)
      offset += 4
    }
  }
  return buffer
}

async function hashFile(filePath) {
  try {
    return `sha256:${sha256(await fs.readFile(filePath))}`
  } catch (_) {
    return null
  }
}

async function writeAtomically(filePath, content) {
  const tempPath = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${randomUUID()}.tmp`)
  await fs.writeFile(tempPath, content)
  await fs.rename(tempPath, filePath)
}

// Keys in a fixed order so a moved part is a one-line diff.
function orderPart(part) {
  return {
    id: part.id,
    name: part.name,
    source: part.source,
    transform: part.transform,
    visible: part.visible,
    locked: part.locked,
    ...(part.build ? { build: part.build } : {}),
  }
}

export async function saveAssemblyProjectFile({ filePath, doc, meshes = {} }) {
  const projectDir = path.dirname(filePath)
  const cacheDir = path.join(projectDir, CACHE_DIR_NAME)
  await fs.mkdir(cacheDir, { recursive: true })
  // Ignored by git by default, without touching the user's own .gitignore.
  await fs.writeFile(path.join(cacheDir, '.gitignore'), '*\n', { flag: 'wx' }).catch(() => {})

  const nonPortable = []
  const parts = []
  for (const part of doc.parts || []) {
    const source = { ...part.source }
    const sources = {}
    if (source.path) {
      const { value, portable } = toProjectPath(source.path, projectDir)
      if (!portable) nonPortable.push(source.path)
      const hash = await hashFile(source.path)
      if (hash) sources[value] = hash
      source.path = value
    }

    const build = {}
    if (Object.keys(sources).length) build.sources = sources
    const positions = meshes[part.id]
    if (positions && positions.length >= 9) {
      const stl = viewportPositionsToStl(positions)
      const key = sha256(stl)
      const cachePath = path.join(cacheDir, `${key}.stl`)
      await fs.writeFile(cachePath, stl, { flag: 'wx' }).catch((err) => {
        if (err.code !== 'EEXIST') throw err
      })
      build.lastGood = key
    }
    parts.push(orderPart({ ...part, source, ...(Object.keys(build).length ? { build } : {}) }))
  }

  const ordered = {
    format: doc.format,
    version: doc.version,
    guide: doc.guide,
    units: doc.units || 'mm',
    parts,
    measurements: doc.measurements || [],
    snap: doc.snap,
  }
  await writeAtomically(filePath, `${JSON.stringify(ordered, null, 2)}\n`)
  return { filePath, name: path.basename(filePath), nonPortable }
}

export function validateAssemblyProject(doc) {
  if (!doc || typeof doc !== 'object') return 'The file is not a JSON object.'
  if (doc.format !== 'forge3d.assembly') return `Unknown format ${JSON.stringify(doc.format)}; expected "forge3d.assembly".`
  if (doc.version !== 2) return `Unsupported version ${JSON.stringify(doc.version)}; this Forge3D reads version 2.`
  if (!Array.isArray(doc.parts)) return '"parts" must be an array.'
  const ids = new Set()
  for (const [index, part] of doc.parts.entries()) {
    if (!part || typeof part.id !== 'string' || !part.id) return `Part ${index + 1} needs a string "id".`
    if (ids.has(part.id)) return `Duplicate part id "${part.id}".`
    ids.add(part.id)
    if (!part.source || typeof part.source.kind !== 'string') return `Part "${part.id}" needs a "source" with a "kind".`
  }
  return null
}

export async function openAssemblyProjectFile(filePath) {
  const projectDir = path.dirname(filePath)
  let doc
  try {
    doc = JSON.parse(await fs.readFile(filePath, 'utf8'))
  } catch (err) {
    return { error: `Could not read ${path.basename(filePath)}: ${err.message}` }
  }
  const invalid = validateAssemblyProject(doc)
  if (invalid) return { error: `${path.basename(filePath)}: ${invalid}` }

  const meshes = {}
  const missingSources = []
  const parts = []
  for (const part of doc.parts) {
    const source = { ...part.source }
    if (source.path) {
      source.path = fromProjectPath(source.path, projectDir)
      if (!(await fs.stat(source.path).then(() => true, () => false))) missingSources.push(part.source.path)
    }
    const key = part.build?.lastGood
    meshes[part.id] = HASH_PATTERN.test(key || '')
      ? await fs.readFile(path.join(projectDir, CACHE_DIR_NAME, `${key}.stl`)).catch(() => null)
      : null
    parts.push({ ...part, source })
  }
  return { doc: { ...doc, parts }, meshes, missingSources }
}
