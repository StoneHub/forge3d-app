import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

// Disk side of the .forge3d Assembly Project (docs/adr/0001-assembly-project-file.md):
// relative paths, schema validation, source/dependency hashes, status evaluation,
// part rebuilds, and content-addressed mesh cache pruning beside the project file.

export const PROJECT_EXTENSION = '.forge3d'
export const CACHE_DIR_NAME = '.forge3d-cache'
export const HASH_PATTERN = /^[0-9a-f]{64}$/
const SHA256_VALUE_PATTERN = /^sha256:[0-9a-f]{64}$/
const PARAM_NAME_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]*$/
const ALLOWED_SOURCE_KINDS = new Set(['scad', 'stl', 'inline-scad', 'derived', 'hole', 'split'])
const ALLOWED_PROFILES = new Set(['quick', 'final'])
const ALLOWED_DERIVED_OPS = new Set(['union', 'subtract', 'intersect'])
const QUICK_PROFILE_OVERRIDES = ['$fn=28', '$fa=14', '$fs=1.5']

export const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex')
export const hashBytes = (bytes) => `sha256:${sha256Hex(bytes)}`

export async function hashFile(filePath) {
  if (!filePath) return null
  try {
    const bytes = await fs.readFile(filePath)
    return hashBytes(bytes)
  } catch (_) {
    return null
  }
}

export async function hashFiles(filePaths = []) {
  const unique = [...new Set((filePaths || []).filter((entry) => typeof entry === 'string' && entry.length > 0))]
  const hashes = {}
  const missing = []
  for (const filePath of unique) {
    const digest = await hashFile(filePath)
    if (digest) hashes[filePath] = digest
    else missing.push(filePath)
  }
  return { hashes, missing }
}

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function isVec3(value) {
  return Array.isArray(value) && value.length === 3 && value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
}

function isValidParamValue(value) {
  return typeof value === 'number' && Number.isFinite(value)
    || typeof value === 'boolean'
    || typeof value === 'string'
    || Array.isArray(value)
}

export function normalizePartParams(params) {
  if (!isPlainObject(params)) return undefined
  const entries = Object.entries(params)
    .filter(([key, value]) => PARAM_NAME_PATTERN.test(key) && isValidParamValue(value))
    .sort(([a], [b]) => a.localeCompare(b))
  if (entries.length === 0) return undefined
  return Object.fromEntries(entries)
}

export function normalizePartProfile(profile) {
  return ALLOWED_PROFILES.has(profile) ? profile : undefined
}

export function paramsToDefineOverrides(params, profile) {
  const overrides = profile === 'quick' ? [...QUICK_PROFILE_OVERRIDES] : []
  const normalized = normalizePartParams(params)
  if (!normalized) return overrides
  for (const [key, value] of Object.entries(normalized)) {
    if (typeof value === 'string') overrides.push(`${key}=${value}`)
    else if (typeof value === 'number' || typeof value === 'boolean') overrides.push(`${key}=${value}`)
    else if (Array.isArray(value)) overrides.push(`${key}=${JSON.stringify(value)}`)
  }
  return overrides
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (isPlainObject(value)) {
    const entries = Object.keys(value)
      .sort()
      .filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    return `{${entries.join(',')}}`
  }
  return JSON.stringify(value)
}

// Hash of the non-file inputs for a part (params, profile, inline code, derived
// operation/operands). Independent of project directory so unsaved-to-saved
// transitions and macOS-to-Windows copies never drift.
export function computePartInputKey(source = {}) {
  const kind = source?.kind || 'unknown'
  const descriptor = { kind }
  if (kind === 'scad' || kind === 'inline-scad') {
    const params = normalizePartParams(source.params)
    const profile = normalizePartProfile(source.profile)
    if (params) descriptor.params = params
    if (profile) descriptor.profile = profile
  }
  if (kind === 'inline-scad') {
    descriptor.codeHash = typeof source.code === 'string' ? hashBytes(Buffer.from(source.code, 'utf8')) : null
  }
  if (kind === 'derived') {
    descriptor.operation = source.operation || null
    descriptor.operands = Array.isArray(source.operands) ? [...source.operands] : []
  }
  return sha256Hex(Buffer.from(canonicalJson(descriptor), 'utf8'))
}

// Content-addressed cache key combining source hashes, input key, and OpenSCAD version.
export function computePartCacheKey({ sourceHashes = {}, inputKey, openscadVersion = null }) {
  const sortedSources = Object.fromEntries(
    Object.entries(sourceHashes || {}).sort(([a], [b]) => a.localeCompare(b)),
  )
  return sha256Hex(Buffer.from(canonicalJson({
    sources: sortedSources,
    inputKey: inputKey || null,
    openscadVersion: openscadVersion || null,
  }), 'utf8'))
}

// Relative to the project folder with '/' separators. A path that cannot be
// relative (another Windows drive) stays absolute and is reported.
export function toProjectPath(absolutePath, projectDir) {
  if (!absolutePath) return { value: null, portable: true }
  if (!path.isAbsolute(absolutePath)) return { value: absolutePath.split(path.sep).join('/'), portable: true }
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

async function writeAtomically(filePath, content) {
  const tempPath = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${randomUUID()}.tmp`)
  try {
    await fs.writeFile(tempPath, content)
    await fs.rename(tempPath, filePath)
  } catch (err) {
    await fs.unlink(tempPath).catch(() => {})
    throw err
  }
}

export async function writeCacheStl(projectDir, key, stlBuffer) {
  if (!projectDir || !HASH_PATTERN.test(key || '') || !Buffer.isBuffer(stlBuffer) || stlBuffer.length === 0) return null
  const cacheDir = path.join(projectDir, CACHE_DIR_NAME)
  await fs.mkdir(cacheDir, { recursive: true })
  await fs.writeFile(path.join(cacheDir, '.gitignore'), '*\n', { flag: 'wx' }).catch(() => {})
  const cachePath = path.join(cacheDir, `${key}.stl`)
  const cached = await fs.access(cachePath).then(() => true, () => false)
  if (!cached) await writeAtomically(cachePath, stlBuffer)
  return cachePath
}

function orderSource(source = {}) {
  const ordered = { kind: source.kind }
  if ('path' in source) ordered.path = source.path
  if ('code' in source) ordered.code = source.code
  if ('operation' in source) ordered.operation = source.operation
  if ('operands' in source) ordered.operands = source.operands
  if ('origin' in source && source.origin !== undefined) ordered.origin = source.origin
  const params = normalizePartParams(source.params)
  if (params) ordered.params = params
  const profile = normalizePartProfile(source.profile)
  if (profile) ordered.profile = profile
  if ('diameter' in source && source.diameter !== undefined) ordered.diameter = source.diameter
  if ('depth' in source && source.depth !== undefined) ordered.depth = source.depth
  if ('through' in source && source.through !== undefined) ordered.through = source.through
  if ('hole' in source && source.hole !== undefined) ordered.hole = source.hole
  if ('split' in source && source.split !== undefined) ordered.split = source.split
  if ('scad' in source && source.scad !== undefined) ordered.scad = source.scad
  if (source.frozen === true) ordered.frozen = true
  // Preserve any extra keys an agent or future tool attached.
  for (const key of Object.keys(source).sort()) {
    if (!(key in ordered) && source[key] !== undefined && key !== 'params' && key !== 'profile') {
      ordered[key] = source[key]
    }
  }
  return ordered
}

function orderBuild(build) {
  if (!isPlainObject(build)) return undefined
  const ordered = {}
  if (isPlainObject(build.sources) && Object.keys(build.sources).length > 0) {
    ordered.sources = Object.fromEntries(
      Object.entries(build.sources).sort(([a], [b]) => a.localeCompare(b)),
    )
  }
  if (HASH_PATTERN.test(build.key || '')) ordered.key = build.key
  if (HASH_PATTERN.test(build.lastGood || '')) ordered.lastGood = build.lastGood
  if (typeof build.openscadVersion === 'string' && build.openscadVersion) ordered.openscadVersion = build.openscadVersion
  return Object.keys(ordered).length > 0 ? ordered : undefined
}

// Keys in a fixed order so a moved part is a one-line diff.
function orderPart(part) {
  const build = orderBuild(part.build)
  return {
    id: part.id,
    name: part.name,
    source: orderSource(part.source),
    transform: part.transform,
    visible: part.visible,
    locked: part.locked,
    ...(build ? { build } : {}),
  }
}

function relativizeBuildSources(sources, projectDir) {
  if (!isPlainObject(sources)) return undefined
  const result = {}
  for (const [sourcePath, digest] of Object.entries(sources)) {
    if (typeof digest !== 'string' || !SHA256_VALUE_PATTERN.test(digest)) continue
    const { value } = toProjectPath(sourcePath, projectDir)
    if (value) result[value] = digest
  }
  return Object.keys(result).length > 0 ? result : undefined
}

function resolveBuildSources(sources, projectDir) {
  if (!isPlainObject(sources)) return undefined
  const result = {}
  for (const [sourcePath, digest] of Object.entries(sources)) {
    if (typeof digest !== 'string' || !SHA256_VALUE_PATTERN.test(digest)) continue
    result[fromProjectPath(sourcePath, projectDir)] = digest
  }
  return Object.keys(result).length > 0 ? result : undefined
}

// Collect all referenced cache keys across every .forge3d project in the folder
// so pruning never deletes a sibling project's cache files.
export async function pruneAssemblyCache(projectDir, { keepKeys = [] } = {}) {
  const cacheDir = path.join(projectDir, CACHE_DIR_NAME)
  const keep = new Set((keepKeys || []).filter((key) => HASH_PATTERN.test(key || '')))

  let dirEntries = []
  try {
    dirEntries = await fs.readdir(projectDir, { withFileTypes: true })
  } catch (_) {
    return { removed: [], kept: keep.size }
  }

  for (const entry of dirEntries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith(PROJECT_EXTENSION)) continue
    try {
      const sibling = JSON.parse(await fs.readFile(path.join(projectDir, entry.name), 'utf8'))
      if (sibling?.format !== 'forge3d.assembly' || !Array.isArray(sibling.parts)) continue
      for (const part of sibling.parts) {
        if (HASH_PATTERN.test(part?.build?.lastGood || '')) keep.add(part.build.lastGood)
        if (HASH_PATTERN.test(part?.build?.key || '')) keep.add(part.build.key)
      }
    } catch (_) {
      // Ignore unreadable sibling files rather than blocking save.
    }
  }

  let cacheEntries = []
  try {
    cacheEntries = await fs.readdir(cacheDir, { withFileTypes: true })
  } catch (_) {
    return { removed: [], kept: keep.size }
  }

  const removed = []
  for (const entry of cacheEntries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.stl')) continue
    const key = entry.name.slice(0, -4)
    if (!HASH_PATTERN.test(key) || keep.has(key)) continue
    try {
      await fs.unlink(path.join(cacheDir, entry.name))
      removed.push(entry.name)
    } catch (_) {}
  }

  return { removed, kept: keep.size }
}

export async function saveAssemblyProjectFile({ filePath, doc, meshes = {}, prune = true }) {
  const projectDir = path.dirname(filePath)
  const cacheDir = path.join(projectDir, CACHE_DIR_NAME)
  await fs.mkdir(cacheDir, { recursive: true })
  // Ignored by git by default, without touching the user's own .gitignore.
  await fs.writeFile(path.join(cacheDir, '.gitignore'), '*\n', { flag: 'wx' }).catch(() => {})

  const nonPortable = []
  const parts = []
  const keepKeys = []
  for (const part of doc.parts || []) {
    const source = { ...part.source }
    if (source.path) {
      const { value, portable } = toProjectPath(source.path, projectDir)
      if (!portable) nonPortable.push(source.path)
      source.path = value
    }

    // Source hashes (build.sources) are recorded only when a part is built,
    // never fabricated at save time from whatever happens to be on disk.
    let build = part.build ? { ...part.build } : undefined
    if (build?.sources) {
      build.sources = relativizeBuildSources(build.sources, projectDir)
    }
    const positions = meshes[part.id]
    if (positions && positions.length >= 9) {
      const stl = viewportPositionsToStl(positions)
      const meshKey = sha256Hex(stl)
      await writeCacheStl(projectDir, meshKey, stl)
      build = { ...(build || {}), lastGood: meshKey }
    }
    if (build?.lastGood) keepKeys.push(build.lastGood)
    if (build?.key) keepKeys.push(build.key)
    parts.push(orderPart({ ...part, source, build }))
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
  const serialized = `${JSON.stringify(ordered, null, 2)}\n`
  await writeAtomically(filePath, serialized)
  const pruneResult = prune ? await pruneAssemblyCache(projectDir, { keepKeys }) : { removed: [], kept: keepKeys.length }
  return {
    filePath,
    name: path.basename(filePath),
    nonPortable,
    prunedCacheCount: pruneResult.removed.length,
    contentHash: sha256Hex(Buffer.from(serialized, 'utf8')),
  }
}

function validateSource(source, partId) {
  if (!isPlainObject(source) || typeof source.kind !== 'string') {
    return `Part "${partId}" needs a "source" with a "kind".`
  }
  if (!ALLOWED_SOURCE_KINDS.has(source.kind)) {
    return `Part "${partId}" has unsupported source kind ${JSON.stringify(source.kind)}.`
  }
  if ((source.kind === 'scad' || source.kind === 'stl') && source.path !== null && typeof source.path !== 'string') {
    return `Part "${partId}" source "${source.kind}" needs a string or null "path".`
  }
  if (source.kind === 'inline-scad' && source.code !== null && typeof source.code !== 'string') {
    return `Part "${partId}" source "inline-scad" needs a string or null "code".`
  }
  if (source.kind === 'derived') {
    if (source.operation !== null && !ALLOWED_DERIVED_OPS.has(source.operation)) {
      return `Part "${partId}" has invalid derived operation ${JSON.stringify(source.operation)}.`
    }
    if (!Array.isArray(source.operands) || source.operands.some((entry) => typeof entry !== 'string' || !entry)) {
      return `Part "${partId}" derived source needs an "operands" array of part IDs.`
    }
  }
  if (source.params !== undefined) {
    if (!isPlainObject(source.params)) return `Part "${partId}" source "params" must be an object.`
    for (const [key, value] of Object.entries(source.params)) {
      if (!PARAM_NAME_PATTERN.test(key)) return `Part "${partId}" has invalid parameter name ${JSON.stringify(key)}.`
      if (!isValidParamValue(value)) return `Part "${partId}" parameter "${key}" has an unsupported value.`
    }
  }
  if (source.profile !== undefined && !ALLOWED_PROFILES.has(source.profile)) {
    return `Part "${partId}" has invalid render profile ${JSON.stringify(source.profile)}.`
  }
  return null
}

function validateBuild(build, partId) {
  if (build === undefined) return null
  if (!isPlainObject(build)) return `Part "${partId}" "build" must be an object.`
  if (build.lastGood !== undefined && !HASH_PATTERN.test(build.lastGood)) {
    return `Part "${partId}" "build.lastGood" must be a 64-character hex SHA-256 hash.`
  }
  if (build.key !== undefined && !HASH_PATTERN.test(build.key)) {
    return `Part "${partId}" "build.key" must be a 64-character hex SHA-256 hash.`
  }
  if (build.sources !== undefined) {
    if (!isPlainObject(build.sources)) return `Part "${partId}" "build.sources" must be an object.`
    for (const [sourcePath, digest] of Object.entries(build.sources)) {
      if (!sourcePath || typeof digest !== 'string' || !SHA256_VALUE_PATTERN.test(digest)) {
        return `Part "${partId}" has invalid build source hash for ${JSON.stringify(sourcePath)}.`
      }
    }
  }
  if (build.openscadVersion !== undefined && typeof build.openscadVersion !== 'string') {
    return `Part "${partId}" "build.openscadVersion" must be a string.`
  }
  return null
}

export function validateAssemblyProject(doc) {
  if (!isPlainObject(doc)) return 'The file is not a JSON object.'
  if (doc.format !== 'forge3d.assembly') return `Unknown format ${JSON.stringify(doc.format)}; expected "forge3d.assembly".`
  if (doc.version !== 2) return `Unsupported version ${JSON.stringify(doc.version)}; this Forge3D reads version 2.`
  if (doc.units !== undefined && doc.units !== 'mm') return `Unsupported units ${JSON.stringify(doc.units)}; expected "mm".`
  if (!Array.isArray(doc.parts)) return '"parts" must be an array.'

  const ids = new Set()
  for (const [index, part] of doc.parts.entries()) {
    if (!isPlainObject(part) || typeof part.id !== 'string' || !part.id) {
      return `Part ${index + 1} needs a string "id".`
    }
    if (ids.has(part.id)) return `Duplicate part id "${part.id}".`
    ids.add(part.id)
  }
  for (const part of doc.parts) {
    if (part.name !== undefined && typeof part.name !== 'string') {
      return `Part "${part.id}" "name" must be a string.`
    }
    const sourceError = validateSource(part.source, part.id)
    if (sourceError) return sourceError
    if (part.transform !== undefined) {
      if (!isPlainObject(part.transform)) return `Part "${part.id}" "transform" must be an object.`
      for (const field of ['position', 'rotation', 'scale']) {
        if (part.transform[field] !== undefined && !isVec3(part.transform[field])) {
          return `Part "${part.id}" transform.${field} must be a 3-number array.`
        }
      }
    }
    if (part.visible !== undefined && typeof part.visible !== 'boolean') {
      return `Part "${part.id}" "visible" must be a boolean.`
    }
    if (part.locked !== undefined && typeof part.locked !== 'boolean') {
      return `Part "${part.id}" "locked" must be a boolean.`
    }
    const buildError = validateBuild(part.build, part.id)
    if (buildError) return buildError
  }

  if (doc.measurements !== undefined) {
    if (!Array.isArray(doc.measurements)) return '"measurements" must be an array.'
    for (const [index, entry] of doc.measurements.entries()) {
      if (!isPlainObject(entry) || typeof entry.id !== 'string' || !entry.id) {
        return `Measurement ${index + 1} needs a string "id".`
      }
      if (typeof entry.distance !== 'number' || !Number.isFinite(entry.distance) || entry.distance < 0) {
        return `Measurement "${entry.id}" needs a finite non-negative "distance".`
      }
      if (!Array.isArray(entry.points) || entry.points.length !== 2) {
        return `Measurement "${entry.id}" needs exactly 2 points.`
      }
      for (const [pointIndex, point] of entry.points.entries()) {
        if (!isPlainObject(point) || !isVec3(point.position)) {
          return `Measurement "${entry.id}" point ${pointIndex + 1} needs a 3-number "position".`
        }
        if (point.partId !== undefined && point.partId !== null && typeof point.partId !== 'string') {
          return `Measurement "${entry.id}" point ${pointIndex + 1} "partId" must be a string or null.`
        }
      }
    }
  }

  if (doc.snap !== undefined) {
    if (!isPlainObject(doc.snap)) return '"snap" must be an object.'
    if (doc.snap.enabled !== undefined && typeof doc.snap.enabled !== 'boolean') return '"snap.enabled" must be a boolean.'
    if (doc.snap.translateStepMm !== undefined && (typeof doc.snap.translateStepMm !== 'number' || !Number.isFinite(doc.snap.translateStepMm) || doc.snap.translateStepMm <= 0)) {
      return '"snap.translateStepMm" must be a positive number.'
    }
    if (doc.snap.rotateStepDeg !== undefined && (typeof doc.snap.rotateStepDeg !== 'number' || !Number.isFinite(doc.snap.rotateStepDeg) || doc.snap.rotateStepDeg <= 0)) {
      return '"snap.rotateStepDeg" must be a positive number.'
    }
  }

  return null
}

// Compute live status ('current' | 'stale' | 'missing') for each part without
// modifying files. Status is never saved to .forge3d (ADR 0001 §7).
export async function evaluateAssemblyPartStatuses({ parts = [], projectDir = null, meshes = {} }) {
  const partMap = new Map(parts.map((part) => [part.id, part]))
  const statuses = {}

  for (const part of parts) {
    const source = part.source || {}
    const build = part.build || null
    const hasMesh = Boolean(meshes[part.id] && meshes[part.id].length > 0)

    if (source.frozen === true) {
      statuses[part.id] = {
        status: hasMesh ? 'current' : 'missing',
        reason: hasMesh ? null : 'Frozen part has no cached mesh',
        missingPaths: [],
        changedPaths: [],
      }
      continue
    }

    if (source.kind === 'scad' || source.kind === 'stl') {
      const sourcePath = source.path
      if (!sourcePath) {
        statuses[part.id] = {
          status: 'missing',
          reason: 'No source file path recorded',
          missingPaths: [],
          changedPaths: [],
        }
        continue
      }

      const recordedSources = build?.sources || null
      const filesToCheck = new Set([sourcePath])
      if (recordedSources) {
        for (const depPath of Object.keys(recordedSources)) filesToCheck.add(depPath)
      }

      const { hashes, missing } = await hashFiles([...filesToCheck])
      if (missing.length > 0) {
        const displayMissing = missing.map((entry) => (projectDir ? toProjectPath(entry, projectDir).value : entry))
        statuses[part.id] = {
          status: 'missing',
          reason: `Missing source: ${displayMissing.join(', ')}`,
          missingPaths: displayMissing,
          changedPaths: [],
        }
        continue
      }

      if (!hasMesh) {
        statuses[part.id] = {
          status: 'stale',
          reason: 'No cached mesh yet',
          missingPaths: [],
          changedPaths: [],
        }
        continue
      }

      const changedPaths = []
      if (recordedSources) {
        if (!recordedSources[sourcePath]) {
          changedPaths.push(projectDir ? toProjectPath(sourcePath, projectDir).value : sourcePath)
        }
        for (const [depPath, expectedHash] of Object.entries(recordedSources)) {
          if (hashes[depPath] !== expectedHash) {
            changedPaths.push(projectDir ? toProjectPath(depPath, projectDir).value : depPath)
          }
        }
      }

      const currentInputKey = computePartInputKey(source)
      const inputChanged = Boolean(build?.key && build.key !== currentInputKey)
      if (changedPaths.length > 0 || inputChanged) {
        const reason = changedPaths.length > 0
          ? `Source changed: ${changedPaths.join(', ')}`
          : 'Part parameters or profile changed'
        statuses[part.id] = {
          status: 'stale',
          reason,
          missingPaths: [],
          changedPaths,
        }
        continue
      }

      statuses[part.id] = { status: 'current', reason: null, missingPaths: [], changedPaths: [] }
      continue
    }

    if (source.kind === 'inline-scad') {
      if (typeof source.code !== 'string' || !source.code.trim()) {
        statuses[part.id] = { status: 'missing', reason: 'Inline SCAD code is empty', missingPaths: [], changedPaths: [] }
        continue
      }
      if (!hasMesh) {
        statuses[part.id] = { status: 'stale', reason: 'No cached mesh yet', missingPaths: [], changedPaths: [] }
        continue
      }
      const recordedSources = build?.sources || null
      if (recordedSources) {
        const { hashes, missing } = await hashFiles(Object.keys(recordedSources))
        if (missing.length > 0) {
          const displayMissing = missing.map((entry) => (projectDir ? toProjectPath(entry, projectDir).value : entry))
          statuses[part.id] = { status: 'missing', reason: `Missing dependency: ${displayMissing.join(', ')}`, missingPaths: displayMissing, changedPaths: [] }
          continue
        }
        const changed = Object.entries(recordedSources)
          .filter(([depPath, expected]) => hashes[depPath] !== expected)
          .map(([depPath]) => (projectDir ? toProjectPath(depPath, projectDir).value : depPath))
        if (changed.length > 0) {
          statuses[part.id] = { status: 'stale', reason: `Dependency changed: ${changed.join(', ')}`, missingPaths: [], changedPaths: changed }
          continue
        }
      }
      const currentInputKey = computePartInputKey(source)
      if (build?.key && build.key !== currentInputKey) {
        statuses[part.id] = { status: 'stale', reason: 'Inline SCAD code or parameters changed', missingPaths: [], changedPaths: [] }
        continue
      }
      statuses[part.id] = { status: 'current', reason: null, missingPaths: [], changedPaths: [] }
      continue
    }

    if (source.kind === 'derived') {
      const operands = Array.isArray(source.operands) ? source.operands : []
      const missingOperands = operands.filter((id) => !partMap.has(id))
      if (missingOperands.length > 0) {
        statuses[part.id] = { status: 'missing', reason: `Missing operand: ${missingOperands.join(', ')}`, missingPaths: [], changedPaths: [] }
        continue
      }
      if (!hasMesh) {
        statuses[part.id] = { status: 'stale', reason: 'No cached mesh yet', missingPaths: [], changedPaths: [] }
        continue
      }
      statuses[part.id] = { status: 'current', reason: null, missingPaths: [], changedPaths: [] }
      continue
    }

    statuses[part.id] = {
      status: hasMesh ? 'current' : 'stale',
      reason: hasMesh ? null : 'No cached mesh yet',
      missingPaths: [],
      changedPaths: [],
    }
  }

  // Second pass: derived parts whose operands are stale/missing become stale.
  for (const part of parts) {
    if (part.source?.kind !== 'derived' || part.source?.frozen === true) continue
    if (statuses[part.id]?.status !== 'current') continue
    const operands = Array.isArray(part.source.operands) ? part.source.operands : []
    const staleOperand = operands.find((id) => statuses[id]?.status && statuses[id].status !== 'current')
    if (staleOperand) {
      statuses[part.id] = {
        status: 'stale',
        reason: `Operand "${staleOperand}" needs update`,
        missingPaths: [],
        changedPaths: [],
      }
    }
  }

  return statuses
}

// Build or rebuild a single project part from its source (scad, stl, or inline-scad).
// Returns updated STL bytes + build metadata (sources, key, lastGood, openscadVersion).
export async function buildAssemblyProjectPart({
  part,
  projectDir = null,
  renderScad,
  openscadVersion = null,
}) {
  const source = part?.source || {}
  if (source.frozen === true) {
    return { ok: false, status: 'failed', error: `Part "${part?.name || part?.id}" is frozen and cannot be rebuilt.` }
  }

  if (source.kind === 'stl') {
    const filePath = source.path
    if (!filePath) return { ok: false, status: 'missing', error: 'No STL source path recorded.' }
    let stlBuffer
    try {
      stlBuffer = await fs.readFile(filePath)
    } catch (_) {
      return { ok: false, status: 'missing', error: `Missing source file: ${filePath}` }
    }
    if (!stlBuffer.length) return { ok: false, status: 'failed', error: `STL file is empty: ${filePath}` }
    const digest = hashBytes(stlBuffer)
    const lastGood = sha256Hex(stlBuffer)
    const key = computePartInputKey(source)
    if (projectDir) await writeCacheStl(projectDir, lastGood, stlBuffer)
    return {
      ok: true,
      stlBuffer,
      build: {
        sources: { [filePath]: digest },
        key,
        lastGood,
      },
      dependencies: [],
    }
  }

  if (source.kind === 'scad') {
    const filePath = source.path
    if (!filePath) return { ok: false, status: 'missing', error: 'No SCAD source path recorded.' }
    const exists = await fs.stat(filePath).then(() => true, () => false)
    if (!exists) return { ok: false, status: 'missing', error: `Missing source file: ${filePath}` }
    if (typeof renderScad !== 'function') {
      return { ok: false, status: 'failed', error: 'OpenSCAD renderer is unavailable.' }
    }
    try {
      const rendered = await renderScad({
        sourcePath: filePath,
        sourceName: path.basename(filePath),
        defineOverrides: paramsToDefineOverrides(source.params, source.profile),
      })
      const depList = [...new Set([filePath, ...(rendered.dependencies || [])])]
      const { hashes } = await hashFiles(depList)
      const lastGood = sha256Hex(rendered.stlBuffer)
      const key = computePartInputKey(source)
      if (projectDir) await writeCacheStl(projectDir, lastGood, rendered.stlBuffer)
      return {
        ok: true,
        stlBuffer: rendered.stlBuffer,
        build: {
          sources: hashes,
          key,
          lastGood,
          ...(openscadVersion ? { openscadVersion } : {}),
        },
        dependencies: rendered.dependencies || [],
        stdout: rendered.stdout || '',
        stderr: rendered.stderr || '',
      }
    } catch (err) {
      return {
        ok: false,
        status: 'failed',
        error: err.forgeMessage || err.stderr || err.stdout || err.message || String(err),
      }
    }
  }

  if (source.kind === 'inline-scad') {
    if (typeof source.code !== 'string' || !source.code.trim()) {
      return { ok: false, status: 'missing', error: 'Inline SCAD code is empty.' }
    }
    if (typeof renderScad !== 'function') {
      return { ok: false, status: 'failed', error: 'OpenSCAD renderer is unavailable.' }
    }
    try {
      const rendered = await renderScad({
        code: source.code,
        sourceName: `${part?.name || part?.id || 'part'}.scad`,
        baseDir: projectDir || null,
        defineOverrides: paramsToDefineOverrides(source.params, source.profile),
      })
      const { hashes } = await hashFiles(rendered.dependencies || [])
      const lastGood = sha256Hex(rendered.stlBuffer)
      const key = computePartInputKey(source)
      if (projectDir) await writeCacheStl(projectDir, lastGood, rendered.stlBuffer)
      return {
        ok: true,
        stlBuffer: rendered.stlBuffer,
        build: {
          ...(Object.keys(hashes).length > 0 ? { sources: hashes } : {}),
          key,
          lastGood,
          ...(openscadVersion ? { openscadVersion } : {}),
        },
        dependencies: rendered.dependencies || [],
        stdout: rendered.stdout || '',
        stderr: rendered.stderr || '',
      }
    } catch (err) {
      return {
        ok: false,
        status: 'failed',
        error: err.forgeMessage || err.stderr || err.stdout || err.message || String(err),
      }
    }
  }

  return { ok: false, status: 'failed', error: `Part source kind "${source.kind}" is not directly buildable here.` }
}

export async function openAssemblyProjectFile(filePath) {
  const projectDir = path.dirname(filePath)
  let rawText
  let doc
  try {
    rawText = await fs.readFile(filePath, 'utf8')
    doc = JSON.parse(rawText)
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
    const build = part.build ? { ...part.build } : undefined
    if (build?.sources) {
      build.sources = resolveBuildSources(build.sources, projectDir)
    }
    const key = build?.lastGood
    meshes[part.id] = HASH_PATTERN.test(key || '')
      ? await fs.readFile(path.join(projectDir, CACHE_DIR_NAME, `${key}.stl`)).catch(() => null)
      : null
    parts.push({ ...part, source, ...(build ? { build } : {}) })
  }

  const partStatuses = await evaluateAssemblyPartStatuses({ parts, projectDir, meshes })
  return {
    doc: { ...doc, parts },
    meshes,
    missingSources,
    partStatuses,
    contentHash: sha256Hex(Buffer.from(rawText, 'utf8')),
    rawText,
  }
}
