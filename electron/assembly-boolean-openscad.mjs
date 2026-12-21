import fs from 'node:fs/promises'
import path from 'node:path'
import { viewportPositionsToStl } from './assembly-project-io.mjs'

// Native OpenSCAD adapter for Assembly Project booleans (issue #11).
// Operands are staged as Z-up scratch STLs in a disposable directory and
// transformed with OpenSCAD's translate/rotate/scale from the shared transform
// policy. Original .scad and .stl files on disk are never modified.

export const OPENSCAD_BOOLEAN_OPERATORS = {
  union: 'union',
  subtract: 'difference',
  intersect: 'intersection',
}

const SINGLE_LINE = /[\r\n]+/g

function sanitizeComment(value, fallback = '') {
  const cleaned = String(value ?? '').replace(SINGLE_LINE, ' ').trim()
  return cleaned || fallback
}

function validateVec3(value, label) {
  if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isFinite)) {
    throw new Error(`Invalid ${label}: expected three finite numbers.`)
  }
  return value.map((entry) => (Object.is(entry, -0) ? 0 : entry))
}

function normalizeScadTransform(transform = {}, operandLabel = 'operand') {
  const position = validateVec3(transform.position ?? [0, 0, 0], `${operandLabel} position`)
  const rotation = validateVec3(transform.rotation ?? [0, 0, 0], `${operandLabel} rotation`)
  const scale = validateVec3(transform.scale ?? [1, 1, 1], `${operandLabel} scale`)
  if (scale.some((axis) => axis === 0)) {
    throw new Error(`Part "${operandLabel}" has a zero scale axis and cannot be used in a boolean operation.`)
  }
  return { position, rotation, scale }
}

function describeOperandSource(source) {
  if (!source || typeof source !== 'object') return 'unknown'
  switch (source.kind) {
    case 'scad':
      return source.path ? `scad:${source.path}` : 'scad:unsaved'
    case 'stl':
      return source.path ? `stl:${source.path}` : 'stl'
    case 'inline-scad':
      return source.origin ? `inline-scad:${source.origin}` : 'inline-scad'
    case 'derived':
      return source.operation ? `derived:${source.operation}` : 'derived'
    default:
      return String(source.kind || 'unknown')
  }
}

function formatVec(vec) {
  return `[${vec.join(', ')}]`
}

export function buildBooleanScad({ operation, operands, operandFiles }) {
  const operator = OPENSCAD_BOOLEAN_OPERATORS[operation]
  if (!operator) {
    throw new Error(`Unsupported boolean operation "${operation}". Expected union, subtract, or intersect.`)
  }
  if (!Array.isArray(operands) || operands.length < 2) {
    throw new Error(`Boolean ${operation} requires at least two operands.`)
  }
  if (!Array.isArray(operandFiles) || operandFiles.length !== operands.length) {
    throw new Error('Operand file list must match operands.')
  }

  const lines = [
    `// Forge3D native assembly boolean (${operation})`,
    '// Operand order is authoritative: operand 1 is the base.',
    `${operator}() {`,
  ]

  operands.forEach((operand, index) => {
    const label = sanitizeComment(operand?.name || operand?.id, `Operand ${index + 1}`)
    const id = sanitizeComment(operand?.id, `operand-${index}`)
    const sourceDesc = sanitizeComment(describeOperandSource(operand?.source), 'unknown')
    const { position, rotation, scale } = normalizeScadTransform(operand?.transform, label)
    const file = operandFiles[index]
    if (typeof file !== 'string' || !/^operand-\d+\.stl$/.test(file)) {
      throw new Error(`Invalid staged operand filename "${file}".`)
    }

    lines.push(`  // Operand ${index + 1}: ${label} (id: ${id}, source: ${sourceDesc})`)
    lines.push(`  translate(${formatVec(position)})`)
    lines.push(`    rotate(${formatVec(rotation)})`)
    lines.push(`      scale(${formatVec(scale)})`)
    lines.push(`        import("${file}");`)
  })

  lines.push('}', '')
  return lines.join('\n')
}

export function countStlTriangles(stlBuffer) {
  if (!Buffer.isBuffer(stlBuffer) || stlBuffer.byteLength === 0) return 0

  // Check ASCII STL first: OpenSCAD often emits ASCII STL by default.
  const probe = stlBuffer.subarray(0, Math.min(stlBuffer.byteLength, 256)).toString('utf8')
  if (probe.trimStart().startsWith('solid')) {
    const text = stlBuffer.toString('utf8')
    const matches = text.match(/\bfacet\s+normal\b/g)
    if (matches) return matches.length
    // An ASCII header with no facets might still be a binary STL whose 80-byte
    // comment starts with "solid", so only treat it as empty ASCII if binary
    // length does not match.
    if (stlBuffer.byteLength < 84) return 0
  }

  if (stlBuffer.byteLength >= 84) {
    const triCount = stlBuffer.readUInt32LE(80)
    const expectedSize = 84 + triCount * 50
    if (Math.abs(expectedSize - stlBuffer.byteLength) <= 2) {
      return triCount
    }
  }

  return 0
}

export function rewriteBooleanDiagnosticText(text, { operation, workDir, scadPath, operands = [], operandFiles = [] } = {}) {
  let cleaned = String(text ?? '')
  const scadLabel = `Assembly boolean (${operation || 'operation'})`
  if (scadPath) cleaned = cleaned.split(scadPath).join(scadLabel)
  cleaned = cleaned.split('boolean.scad').join(scadLabel)
  operandFiles.forEach((file, index) => {
    const label = `"${sanitizeComment(operands[index]?.name || operands[index]?.id, `Operand ${index + 1}`)}"`
    if (workDir) cleaned = cleaned.split(path.join(workDir, file)).join(label)
    cleaned = cleaned.split(file).join(label)
  })
  if (workDir) cleaned = cleaned.split(workDir).join('<boolean-staging>')
  return cleaned.trim()
}

export function extractOpenScadWarnings(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^WARNING:/i.test(line))
}

function emptyGeometryMessage(operation) {
  if (operation === 'intersect') {
    return 'Boolean intersect produced empty geometry. Make sure the selected parts overlap.'
  }
  if (operation === 'subtract') {
    return 'Boolean subtract produced empty geometry. The cutter removed the entire base part.'
  }
  return `Boolean ${operation} produced empty geometry.`
}

export function formatBooleanFailure(error, context = {}) {
  const { operation = 'boolean' } = context
  const parts = [...new Set([error?.stderr, error?.stdout, error?.message]
    .filter(Boolean)
    .map((value) => rewriteBooleanDiagnosticText(value, context))
    .filter(Boolean))]
  const combined = parts.join('\n')

  if (error?.cancelled) {
    return `Boolean ${operation} cancelled.`
  }
  if (/current top level object is empty/i.test(combined)) {
    return emptyGeometryMessage(operation)
  }
  return combined || `Boolean ${operation} failed.`
}

export function createOpenScadBooleanAdapter({
  renderInput,
  createWorkDir,
  writeStl = viewportPositionsToStl,
  preserveFailedWrapper = false,
}) {
  return {
    id: 'openscad',
    name: 'OpenSCAD',
    async run({ operation, operands } = {}, options = {}) {
      if (!OPENSCAD_BOOLEAN_OPERATORS[operation]) {
        throw new Error(`Unsupported boolean operation "${operation}". Expected union, subtract, or intersect.`)
      }
      if (!Array.isArray(operands) || operands.length < 2) {
        throw new Error(`Boolean ${operation} requires at least two operands.`)
      }

      const validatedOperands = operands.map((operand, index) => {
        const label = sanitizeComment(operand?.name || operand?.id, `Operand ${index + 1}`)
        const positions = operand?.positions
        if (!positions || typeof positions.length !== 'number' || positions.length < 9 || positions.length % 9 !== 0) {
          throw new Error(`Part "${label}" has no triangle geometry for boolean ${operation}.`)
        }
        for (let i = 0; i < positions.length; i += 1) {
          if (!Number.isFinite(positions[i])) {
            throw new Error(`Part "${label}" contains non-finite vertex coordinates and cannot be used in boolean ${operation}.`)
          }
        }
        return {
          id: operand?.id || `operand-${index}`,
          name: label,
          source: operand?.source || null,
          transform: normalizeScadTransform(operand?.transform, label),
          positions,
        }
      })

      const startedAt = Date.now()
      const workDir = await createWorkDir()
      const operandFiles = validatedOperands.map((_, index) => `operand-${index}.stl`)
      const scadPath = path.join(workDir, 'boolean.scad')
      const outputPath = path.join(workDir, 'result.stl')
      const diagnosticContext = {
        operation,
        workDir,
        scadPath,
        operands: validatedOperands,
        operandFiles,
      }
      const keepOnFailure = Boolean(options.preserveFailedWrapper ?? preserveFailedWrapper)
      let succeeded = false
      let scadWritten = false
      let keptWrapper = false

      try {
        await Promise.all(validatedOperands.map((operand, index) => (
          fs.writeFile(path.join(workDir, operandFiles[index]), writeStl(operand.positions))
        )))

        const scad = buildBooleanScad({
          operation,
          operands: validatedOperands,
          operandFiles,
        })
        await fs.writeFile(scadPath, scad, 'utf8')
        scadWritten = true

        const rendered = await renderInput(scadPath, outputPath, {
          ...options,
          cwd: workDir,
          removeInput: false,
          emitProgress: false,
        })

        const stlBuffer = rendered?.stlBuffer
        const triangleCount = countStlTriangles(stlBuffer)
        const stdout = rewriteBooleanDiagnosticText(rendered?.stdout, diagnosticContext)
        const stderr = rewriteBooleanDiagnosticText(rendered?.stderr, diagnosticContext)
        const warnings = extractOpenScadWarnings(stderr)

        if (!Buffer.isBuffer(stlBuffer) || triangleCount === 0) {
          const emptyError = new Error(emptyGeometryMessage(operation))
          emptyError.stdout = rendered?.stdout || ''
          emptyError.stderr = rendered?.stderr || ''
          emptyError.command = rendered?.command || null
          throw emptyError
        }

        succeeded = true
        return {
          ok: true,
          engine: 'openscad',
          stlBuffer,
          triangleCount,
          stdout,
          stderr,
          warnings,
          command: rendered?.command || null,
          elapsedMs: Date.now() - startedAt,
          scad,
          provenance: {
            operation,
            operands: validatedOperands.map(({ id, name, source, transform }) => ({
              id,
              name,
              source,
              transform,
            })),
          },
        }
      } catch (error) {
        const stdout = rewriteBooleanDiagnosticText(error?.stdout, diagnosticContext)
        const stderr = rewriteBooleanDiagnosticText(error?.stderr, diagnosticContext)
        const warnings = extractOpenScadWarnings(stderr)
        keptWrapper = Boolean(keepOnFailure && scadWritten && !error?.cancelled)
        error.forgeMessage = formatBooleanFailure(error, diagnosticContext)
        error.diagnostics = {
          stdout,
          stderr,
          warnings,
          command: error?.command || null,
          exitCode: Number.isInteger(error?.code) ? error.code : null,
          elapsedMs: Date.now() - startedAt,
          cancelled: Boolean(error?.cancelled),
          timedOut: Boolean(error?.timedOut),
          wrapperPath: keptWrapper ? scadPath : null,
        }
        throw error
      } finally {
        if (succeeded || !keptWrapper) {
          await fs.rm(workDir, { recursive: true, force: true }).catch(() => {})
        }
      }
    },
  }
}
