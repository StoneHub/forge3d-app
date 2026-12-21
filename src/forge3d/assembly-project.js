import { createAssemblyGeometryFromStlBytes, createAssemblyPart } from './assembly.js';
import { scadTransformToViewport, viewportTransformToScad } from './assembly-transform.js';
export { scadTransformToViewport, viewportTransformToScad };

// The .forge3d Assembly Project format (docs/adr/0001-assembly-project-file.md).
// The file never holds a mesh. Placement is stored in OpenSCAD's Z-up frame,
// where `rotation` means rotate([x, y, z]); the viewport works in Y-up with
// Three.js XYZ Euler order. Paths stay absolute here; the main process makes
// them relative to the project file and owns the mesh cache.

export const PROJECT_FORMAT = 'forge3d.assembly';
export const PROJECT_VERSION = 2;
export const PROJECT_GUIDE_URL = 'https://github.com/StoneHub/forge3d-app/blob/main/docs/forge3d-file-format.md';

// Map the app's part sources to the file's source kinds. Anything whose
// inputs were never recorded is marked `frozen`: it reopens from its cached
// mesh but cannot be rebuilt.
// The hole pick (viewport frame) and the cutter's OpenSCAD, kept so the
// inspector still shows them after a round trip.
function appData(metadata) {
  return {
    ...(metadata.hole ? { hole: metadata.hole } : {}),
    ...(typeof metadata.scad === 'string' ? { scad: metadata.scad } : {}),
  };
}

export function partSourceToProject(part) {
  const source = part.source || {};
  const metadata = part.metadata || {};
  switch (source.kind) {
    case 'active-render':
      if (source.filePath) return { kind: 'scad', path: source.filePath, origin: 'design' };
      return typeof source.code === 'string'
        ? { kind: 'inline-scad', code: source.code, origin: 'unsaved' }
        : { kind: 'inline-scad', code: null, origin: 'unsaved', frozen: true };
    case 'scad-file':
      return source.filePath ? { kind: 'scad', path: source.filePath } : { kind: 'scad', path: null, frozen: true };
    case 'stl-file':
      return source.filePath ? { kind: 'stl', path: source.filePath } : { kind: 'stl', path: null, frozen: true };
    case 'mcp-openscad':
      return { kind: 'inline-scad', code: typeof source.code === 'string' ? source.code : null, origin: 'mcp' };
    case 'derived':
      return Array.isArray(metadata.derivedFrom) && metadata.operation
        ? { kind: 'derived', operation: metadata.operation, operands: [...metadata.derivedFrom], ...appData(metadata) }
        : { kind: 'derived', operation: metadata.operation || null, operands: [], frozen: true };
    case 'hole':
      return { kind: 'hole', ...(metadata.hole ? appData(metadata) : { frozen: true }) };
    default:
      return { kind: source.kind || 'unknown', frozen: true };
  }
}

export function projectSourceToPart(projectSource = {}) {
  const frozen = projectSource.frozen === true ? { frozen: true } : {};
  switch (projectSource.kind) {
    case 'scad':
      return projectSource.origin === 'design'
        // Refresh from the open design matches parts by file path.
        ? { source: { kind: 'active-render', filePath: projectSource.path || null, ...frozen }, metadata: {} }
        : { source: { kind: 'scad-file', filePath: projectSource.path || null, ...frozen }, metadata: {} };
    case 'stl':
      return { source: { kind: 'stl-file', filePath: projectSource.path || null, ...frozen }, metadata: {} };
    case 'inline-scad':
      return projectSource.origin === 'mcp'
        ? { source: { kind: 'mcp-openscad', code: projectSource.code ?? null, ...frozen }, metadata: {} }
        : { source: { kind: 'active-render', filePath: null, code: projectSource.code ?? null, ...frozen }, metadata: {} };
    case 'derived':
      return {
        source: { kind: 'derived', filePath: null, ...frozen },
        metadata: { derivedFrom: [...(projectSource.operands || [])], operation: projectSource.operation || null, ...appData(projectSource) },
      };
    case 'hole':
      return { source: { kind: 'hole', filePath: null, ...frozen }, metadata: appData(projectSource) };
    default:
      return { source: { kind: projectSource.kind || 'unknown', filePath: null, frozen: true }, metadata: {} };
  }
}

function geometryPositions(geometry) {
  return Array.from(geometry?.getAttribute('position')?.array || []);
}

// The document (absolute paths) plus each part's mesh, in viewport space, for
// the main process to cache. Parts that opened without a cached mesh are
// written back exactly as they were read, so saving never drops them.
export function buildAssemblyProject(assemblyScene = {}) {
  const parts = assemblyScene.parts || [];
  return {
    doc: {
      format: PROJECT_FORMAT,
      version: PROJECT_VERSION,
      guide: PROJECT_GUIDE_URL,
      units: 'mm',
      parts: parts.map((part) => ({
        id: part.id,
        name: part.name,
        source: partSourceToProject(part),
        transform: viewportTransformToScad(part.transform),
        visible: part.visible !== false,
        locked: part.locked === true,
      })).concat(assemblyScene.unbuiltParts || []),
      measurements: [],
      snap: assemblyScene.snap || { enabled: true, translateStepMm: 1, rotateStepDeg: 15 },
    },
    meshes: Object.fromEntries(parts.map((part) => [part.id, geometryPositions(part.geometry)])),
  };
}

// Rebuild the app scene from an opened project: `doc` with absolute paths and
// `meshes` mapping part id to binary STL bytes from the cache (or null).
export function openAssemblyProject({ doc, meshes = {} }) {
  const parts = [];
  const unbuiltParts = [];
  for (const entry of doc?.parts || []) {
    const bytes = meshes[entry.id];
    if (!bytes || bytes.length === 0) {
      unbuiltParts.push(entry);
      continue;
    }
    const { source, metadata } = projectSourceToPart(entry.source);
    parts.push(createAssemblyPart({
      id: entry.id,
      name: entry.name,
      source,
      metadata,
      geometry: createAssemblyGeometryFromStlBytes(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)),
      transform: scadTransformToViewport(entry.transform),
      visible: entry.visible !== false,
      locked: entry.locked === true,
    }));
  }
  return {
    scene: {
      parts,
      unbuiltParts,
      selectedPartId: parts[0]?.id || null,
      snap: {
        enabled: doc?.snap?.enabled !== false,
        translateStepMm: Number(doc?.snap?.translateStepMm) > 0 ? Number(doc.snap.translateStepMm) : 1,
        rotateStepDeg: Number(doc?.snap?.rotateStepDeg) > 0 ? Number(doc.snap.rotateStepDeg) : 15,
      },
    },
    unavailable: unbuiltParts.map((entry) => entry.name || entry.id),
  };
}
