import { createAssemblyGeometryFromStlBytes, createAssemblyPart } from './assembly.js';
import { partSourceToProject } from './assembly-project.js';
import { viewportTransformToScad } from './assembly-transform.js';

// Assembly Project boolean intent contract (issue #11, ADR 0001).
// Derived results remain derived parts backed by ordered operand provenance;
// the UI passes this backend-agnostic intent to whatever geometry adapter is
// wired through Electron IPC, without depending on process or CLI details.

export const ASSEMBLY_BOOLEAN_OPERATIONS = ['union', 'subtract', 'intersect'];

function extractNonIndexedPositions(geometry, partLabel) {
  if (!geometry?.getAttribute) {
    throw new Error(`Part "${partLabel}" has no geometry for a boolean operation.`);
  }
  const prepared = geometry.index ? geometry.toNonIndexed() : geometry;
  try {
    const position = prepared.getAttribute('position')?.array;
    if (!position || position.length < 9 || position.length % 9 !== 0) {
      throw new Error(`Part "${partLabel}" has no triangle geometry for a boolean operation.`);
    }
    return Array.from(position);
  } finally {
    if (prepared !== geometry) prepared.dispose();
  }
}

export function buildDerivedPartName(operation, operands) {
  const names = (operands || []).map((operand) => operand?.name || operand?.id || 'Part');
  if (names.length < 2) return names[0] || 'Derived Part';
  return `${names[0]} ${operation} ${names.slice(1).join(' + ')}`;
}

// Build a serializable, backend-agnostic boolean intent using the shared
// Z-up transform policy and .forge3d source provenance. Operand order is
// preserved verbatim (first operand is the base for subtract).
export function createAssemblyBooleanIntent({ operation, operands }) {
  if (!ASSEMBLY_BOOLEAN_OPERATIONS.includes(operation)) {
    throw new Error(`Unsupported boolean operation "${operation}". Expected one of: ${ASSEMBLY_BOOLEAN_OPERATIONS.join(', ')}.`);
  }
  if (!Array.isArray(operands) || operands.length < 2) {
    throw new Error(`Boolean ${operation} requires at least two parts.`);
  }

  const seenIds = new Set();
  const normalizedOperands = operands.map((part, index) => {
    if (!part || typeof part !== 'object' || typeof part.id !== 'string' || !part.id) {
      throw new Error(`Boolean operand ${index + 1} is missing a valid part id.`);
    }
    if (seenIds.has(part.id)) {
      throw new Error(`Boolean ${operation} cannot use the same part ("${part.name || part.id}") more than once.`);
    }
    seenIds.add(part.id);

    const label = part.name || part.id;
    const transform = viewportTransformToScad(part.transform);
    if (transform.scale.some((axis) => !Number.isFinite(axis) || axis === 0)) {
      throw new Error(`Part "${label}" has a zero scale axis and cannot be used in a boolean operation.`);
    }

    return {
      id: part.id,
      name: label,
      source: partSourceToProject(part),
      transform,
      positions: extractNonIndexedPositions(part.geometry, label),
    };
  });

  return {
    operation,
    operands: normalizedOperands,
  };
}

// Convert a backend STL result into a derived Assembly part (ADR 0001).
// The result stays derived and rebuildable from its ordered operands;
// original .scad or .stl files are never modified.
export function createDerivedBooleanPart({ intent, result, name, extraMetadata = {} }) {
  if (!intent || !ASSEMBLY_BOOLEAN_OPERATIONS.includes(intent.operation) || !Array.isArray(intent.operands) || intent.operands.length < 2) {
    throw new Error('A valid boolean intent is required to build a derived part.');
  }
  const rawStl = result?.stl;
  const bytes = rawStl instanceof Uint8Array
    ? rawStl
    : rawStl instanceof ArrayBuffer
      ? new Uint8Array(rawStl)
      : Array.isArray(rawStl)
        ? Uint8Array.from(rawStl)
        : null;
  if (!bytes || bytes.byteLength === 0) {
    throw new Error(`Boolean ${intent.operation} produced empty geometry.`);
  }

  const geometry = createAssemblyGeometryFromStlBytes(bytes);
  try {
    const count = geometry.getAttribute('position')?.count || 0;
    if (count < 3) {
      throw new Error(`Boolean ${intent.operation} produced empty geometry.`);
    }

    return createAssemblyPart({
      name: name || buildDerivedPartName(intent.operation, intent.operands),
      source: { kind: 'derived', filePath: null },
      geometry,
      metadata: {
        derivedFrom: intent.operands.map((operand) => operand.id),
        operation: intent.operation,
        provenance: {
          engine: result?.engine || 'openscad',
          operands: intent.operands.map((operand) => ({
            id: operand.id,
            name: operand.name,
            source: operand.source,
            transform: operand.transform,
          })),
        },
        ...extraMetadata,
      },
    });
  } finally {
    geometry.dispose();
  }
}

// Hide the input operands, retain any auxiliary parts (such as a hole cutter),
// append the derived result, and select it without touching source parts.
export function applyAssemblyBooleanResult(scene, { derivedPart, operandIds = [], extraParts = [] }) {
  const hiddenIds = new Set(operandIds);
  return {
    ...scene,
    parts: [
      ...(scene?.parts || []).map((part) => (
        hiddenIds.has(part.id) ? { ...part, visible: false } : part
      )),
      ...extraParts,
      derivedPart,
    ],
    selectedPartId: derivedPart.id,
    selectedPartIds: [derivedPart.id],
  };
}

export function formatBooleanDiagnosticReport({ operation, operands = [], message, diagnostics = null } = {}) {
  const operandNames = (operands || [])
    .map((operand) => operand?.name || operand?.id)
    .filter(Boolean);
  const lines = [
    `Operation: ${operation || 'boolean'}`,
    ...(operandNames.length > 0 ? [`Operands: ${operandNames.join(', ')}`] : []),
    `Error: ${message || `Boolean ${operation || ''} failed.`.trim()}`,
  ];
  if (Number.isInteger(diagnostics?.exitCode)) {
    lines.push(`Exit code: ${diagnostics.exitCode}`);
  }
  if (diagnostics?.stderr && String(diagnostics.stderr).trim() && String(diagnostics.stderr).trim() !== String(message || '').trim()) {
    lines.push('', 'OpenSCAD stderr:', String(diagnostics.stderr).trim());
  }
  if (diagnostics?.stdout && String(diagnostics.stdout).trim()) {
    lines.push('', 'OpenSCAD stdout:', String(diagnostics.stdout).trim());
  }
  if (typeof diagnostics?.wrapperPath === 'string' && diagnostics.wrapperPath.trim()) {
    lines.push('', `Boolean wrapper: ${diagnostics.wrapperPath.trim()}`);
  }
  return lines.join('\n');
}

export function createBooleanError(response, operation, { operands = [] } = {}) {
  const message = typeof response?.error === 'string' && response.error.trim()
    ? response.error.trim()
    : `Boolean ${operation} failed.`;
  const diagnostics = response?.diagnostics || null;
  const wrapperPath = typeof diagnostics?.wrapperPath === 'string' && diagnostics.wrapperPath.trim()
    ? diagnostics.wrapperPath.trim()
    : null;
  const error = new Error(message);
  error.diagnostics = diagnostics;
  error.warnings = Array.isArray(diagnostics?.warnings) ? diagnostics.warnings : [];
  error.cancelled = Boolean(diagnostics?.cancelled);
  error.wrapperPath = wrapperPath;
  error.failureRecord = {
    operation,
    operands: (operands || []).map((operand) => operand?.name || operand?.id).filter(Boolean),
    message,
    wrapperPath,
    copyText: formatBooleanDiagnosticReport({ operation, operands, message, diagnostics }),
  };
  return error;
}
