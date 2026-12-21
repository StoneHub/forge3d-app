import * as THREE from 'three';
import { createAssemblyGeometryFromStlBytes, createAssemblyPart } from './assembly.js';
import { normalizeTransform } from './assembly-transform.js';

// The .forge3d Assembly Project format (docs/adr/0001-assembly-project-file.md).
// The file never holds a mesh. Placement and measurements are stored in OpenSCAD's
// Z-up frame, where `rotation` means rotate([x, y, z]); the viewport works in
// Y-up with Three.js XYZ Euler order. Paths stay absolute here; the main process
// makes them relative to the project file and owns the mesh cache.

export const PROJECT_FORMAT = 'forge3d.assembly';
export const PROJECT_VERSION = 2;
export const PROJECT_GUIDE_URL = 'https://github.com/StoneHub/forge3d-app/blob/main/docs/forge3d-file-format.md';

const SCAD_TO_VIEWPORT = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
const VIEWPORT_TO_SCAD = SCAD_TO_VIEWPORT.clone().invert();
const PARAM_NAME_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const ALLOWED_PROFILES = new Set(['quick', 'final']);
const KNOWN_PROJECT_SOURCE_KEYS = new Set([
  'kind', 'path', 'code', 'origin', 'params', 'profile', 'operation', 'operands',
  'diameter', 'depth', 'through', 'hole', 'scad', 'frozen',
]);

// Trim float noise so a saved file diffs cleanly (90, not 89.99999999999999).
function tidy(value) {
  const rounded = Math.round((Number(value) || 0) * 1e6) / 1e6;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function viewportPointToScad(point = [0, 0, 0]) {
  const x = Number(point?.[0]) || 0;
  const y = Number(point?.[1]) || 0;
  const z = Number(point?.[2]) || 0;
  return [tidy(x), tidy(-z), tidy(y)];
}

export function scadPointToViewport(point = [0, 0, 0]) {
  const x = Number(point?.[0]) || 0;
  const y = Number(point?.[1]) || 0;
  const z = Number(point?.[2]) || 0;
  return [tidy(x), tidy(z), tidy(-y)];
}

function changeFrame({ position, rotation, scale }, frame, fromOrder, toOrder) {
  const inverse = frame.clone().invert();
  const nextPosition = new THREE.Vector3(...position).applyQuaternion(frame);
  const quaternion = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(...rotation.map(THREE.MathUtils.degToRad), fromOrder),
  );
  // Conjugating by the frame rotation expresses the same rotation in the other frame.
  const nextQuaternion = frame.clone().multiply(quaternion).multiply(inverse);
  const euler = new THREE.Euler().setFromQuaternion(nextQuaternion, toOrder);
  // A frame change by a quarter turn about X swaps the Y and Z scale axes.
  return {
    position: nextPosition.toArray().map(tidy),
    rotation: [euler.x, euler.y, euler.z].map((value) => tidy(THREE.MathUtils.radToDeg(value))),
    scale: [scale[0], scale[2], scale[1]].map(tidy),
  };
}

// OpenSCAD rotate([x,y,z]) rotates about X, then Y, then Z: Rz·Ry·Rx, which is
// Three.js Euler order 'ZYX'.
export function viewportTransformToScad(transform) {
  return changeFrame(normalizeTransform(transform), VIEWPORT_TO_SCAD, 'XYZ', 'ZYX');
}

export function scadTransformToViewport(transform) {
  return changeFrame(normalizeTransform(transform), SCAD_TO_VIEWPORT, 'ZYX', 'XYZ');
}

export function normalizeSourceParams(params) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return undefined;
  const entries = Object.entries(params)
    .filter(([key, value]) => PARAM_NAME_PATTERN.test(key) && (
      (typeof value === 'number' && Number.isFinite(value))
      || typeof value === 'boolean'
      || typeof value === 'string'
      || Array.isArray(value)
    ))
    .sort(([a], [b]) => a.localeCompare(b));
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

export function normalizeSourceProfile(profile) {
  return ALLOWED_PROFILES.has(profile) ? profile : undefined;
}

function scadOptions(source) {
  const params = normalizeSourceParams(source?.params);
  const profile = normalizeSourceProfile(source?.profile);
  return {
    ...(params ? { params } : {}),
    ...(profile ? { profile } : {}),
  };
}

function extraSourceKeys(projectSource = {}) {
  const extra = {};
  for (const [key, value] of Object.entries(projectSource)) {
    if (!KNOWN_PROJECT_SOURCE_KEYS.has(key) && value !== undefined) extra[key] = value;
  }
  return Object.keys(extra).length > 0 ? extra : undefined;
}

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
  const extra = source.extra && typeof source.extra === 'object' ? { ...source.extra } : {};
  const opts = scadOptions(source);
  switch (source.kind) {
    case 'active-render':
      if (source.filePath) return { ...extra, kind: 'scad', path: source.filePath, origin: 'design', ...opts };
      return typeof source.code === 'string'
        ? { ...extra, kind: 'inline-scad', code: source.code, origin: 'unsaved', ...opts }
        : { ...extra, kind: 'inline-scad', code: null, origin: 'unsaved', ...opts, frozen: true };
    case 'scad-file':
      return source.filePath
        ? { ...extra, kind: 'scad', path: source.filePath, ...opts }
        : { ...extra, kind: 'scad', path: null, ...opts, frozen: true };
    case 'stl-file':
      return source.filePath
        ? { ...extra, kind: 'stl', path: source.filePath }
        : { ...extra, kind: 'stl', path: null, frozen: true };
    case 'mcp-openscad':
      return { ...extra, kind: 'inline-scad', code: typeof source.code === 'string' ? source.code : null, origin: 'mcp', ...opts };
    case 'derived':
      return Array.isArray(metadata.derivedFrom) && metadata.operation
        ? { ...extra, kind: 'derived', operation: metadata.operation, operands: [...metadata.derivedFrom], ...appData(metadata) }
        : { ...extra, kind: 'derived', operation: metadata.operation || null, operands: [], ...appData(metadata), frozen: true };
    case 'hole':
      return { ...extra, kind: 'hole', ...(metadata.hole ? appData(metadata) : { frozen: true }) };
    default:
      return { ...extra, kind: source.kind || 'unknown', frozen: true };
  }
}

export function projectSourceToPart(projectSource = {}) {
  const frozen = projectSource.frozen === true ? { frozen: true } : {};
  const opts = scadOptions(projectSource);
  const extra = extraSourceKeys(projectSource);
  const withExtra = extra ? { extra } : {};
  switch (projectSource.kind) {
    case 'scad':
      return projectSource.origin === 'design'
        // Refresh from the open design matches parts by file path.
        ? { source: { kind: 'active-render', filePath: projectSource.path || null, ...opts, ...frozen, ...withExtra }, metadata: {} }
        : { source: { kind: 'scad-file', filePath: projectSource.path || null, ...opts, ...frozen, ...withExtra }, metadata: {} };
    case 'stl':
      return { source: { kind: 'stl-file', filePath: projectSource.path || null, ...frozen, ...withExtra }, metadata: {} };
    case 'inline-scad':
      return projectSource.origin === 'mcp'
        ? { source: { kind: 'mcp-openscad', code: projectSource.code ?? null, ...opts, ...frozen, ...withExtra }, metadata: {} }
        : { source: { kind: 'active-render', filePath: null, code: projectSource.code ?? null, ...opts, ...frozen, ...withExtra }, metadata: {} };
    case 'derived':
      return {
        source: { kind: 'derived', filePath: null, ...frozen, ...withExtra },
        metadata: { derivedFrom: [...(projectSource.operands || [])], operation: projectSource.operation || null, ...appData(projectSource) },
      };
    case 'hole':
      return { source: { kind: 'hole', filePath: null, ...frozen, ...withExtra }, metadata: appData(projectSource) };
    default:
      return { source: { kind: projectSource.kind || 'unknown', filePath: null, frozen: true, ...withExtra }, metadata: {} };
  }
}

function serializeBuild(build) {
  if (!build || typeof build !== 'object') return undefined;
  const out = {};
  if (build.sources && typeof build.sources === 'object' && Object.keys(build.sources).length > 0) {
    out.sources = { ...build.sources };
  }
  if (typeof build.key === 'string' && build.key) out.key = build.key;
  if (typeof build.lastGood === 'string' && build.lastGood) out.lastGood = build.lastGood;
  if (typeof build.openscadVersion === 'string' && build.openscadVersion) out.openscadVersion = build.openscadVersion;
  return Object.keys(out).length > 0 ? out : undefined;
}

function stripRuntimeFields(entry) {
  if (!entry || typeof entry !== 'object') return entry;
  const { status: _status, statusDetail: _statusDetail, ...rest } = entry;
  return rest;
}

export function serializeMeasurementsForProject(measurementState = null) {
  const history = Array.isArray(measurementState?.history)
    ? measurementState.history
    : Array.isArray(measurementState)
      ? measurementState
      : [];
  return history
    .filter((entry) => entry && Array.isArray(entry.points) && entry.points.length === 2 && Number.isFinite(entry.distance))
    .map((entry) => ({
      id: String(entry.id || `measurement-${entry.createdAt || 0}`),
      label: String(entry.label || 'Measurement'),
      distance: tidy(entry.distance),
      ...(Number.isFinite(entry.createdAt) ? { createdAt: entry.createdAt } : {}),
      points: entry.points.map((point) => ({
        position: viewportPointToScad(point?.position),
        partId: point?.partId || null,
      })),
    }));
}

export function deserializeMeasurementsFromProject(measurements = []) {
  const history = Array.isArray(measurements)
    ? measurements
        .filter((entry) => entry && Array.isArray(entry.points) && entry.points.length === 2 && Number.isFinite(entry.distance))
        .map((entry) => ({
          id: String(entry.id || `measurement-${Date.now()}`),
          label: String(entry.label || 'Measurement'),
          distance: Number(entry.distance),
          createdAt: Number.isFinite(entry.createdAt) ? entry.createdAt : Date.now(),
          points: entry.points.map((point) => ({
            position: scadPointToViewport(point?.position),
            partId: point?.partId || null,
          })),
        }))
    : [];
  return {
    enabled: false,
    points: [],
    distance: null,
    history,
  };
}

function geometryPositions(geometry) {
  return Array.from(geometry?.getAttribute('position')?.array || []);
}

// The document (absolute paths) plus each part's mesh, in viewport space, for
// the main process to cache. Parts that opened without a cached mesh are
// written back exactly as they were read, so saving never drops them.
export function buildAssemblyProject(assemblyScene = {}, assemblyMeasurement = null) {
  const parts = assemblyScene.parts || [];
  const unbuiltParts = (assemblyScene.unbuiltParts || []).map(stripRuntimeFields);
  return {
    doc: {
      format: PROJECT_FORMAT,
      version: PROJECT_VERSION,
      guide: PROJECT_GUIDE_URL,
      units: 'mm',
      parts: parts.map((part) => {
        const build = serializeBuild(part.build);
        return {
          id: part.id,
          name: part.name,
          source: partSourceToProject(part),
          transform: viewportTransformToScad(part.transform),
          visible: part.visible !== false,
          locked: part.locked === true,
          ...(build ? { build } : {}),
        };
      }).concat(unbuiltParts),
      measurements: serializeMeasurementsForProject(assemblyMeasurement),
      snap: assemblyScene.snap || { enabled: true, translateStepMm: 1, rotateStepDeg: 15 },
    },
    meshes: Object.fromEntries(parts.map((part) => [part.id, geometryPositions(part.geometry)])),
  };
}

// Rebuild the app scene from an opened project: `doc` with absolute paths,
// `meshes` mapping part id to binary STL bytes from the cache (or null), and
// computed `partStatuses`.
export function openAssemblyProject({ doc, meshes = {}, partStatuses = {} }) {
  const parts = [];
  const unbuiltParts = [];
  for (const entry of doc?.parts || []) {
    const statusInfo = partStatuses[entry.id] || null;
    const bytes = meshes[entry.id];
    if (!bytes || bytes.length === 0) {
      unbuiltParts.push({
        ...entry,
        status: statusInfo?.status || 'stale',
        statusDetail: statusInfo?.reason || 'No cached mesh yet',
      });
      continue;
    }
    const { source, metadata } = projectSourceToPart(entry.source);
    parts.push(createAssemblyPart({
      id: entry.id,
      name: entry.name || entry.id,
      source,
      metadata,
      build: entry.build || null,
      status: statusInfo?.status || 'current',
      statusDetail: statusInfo?.reason || null,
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
    measurement: deserializeMeasurementsFromProject(doc?.measurements || []),
    unavailable: unbuiltParts.map((entry) => entry.name || entry.id),
  };
}

// Logical project signature for dirty-state detection. Intentionally excludes
// ephemeral UI state (selectedPartId, active measure draft, computed statuses)
// and build cache metadata so background rebuilds don't falsely mark a clean
// scene dirty when an agent edits the .forge3d file.
export function computeProjectDocDirtySignature(doc = {}) {
  const normalized = {
    parts: (doc.parts || []).map((part) => ({
      id: part.id,
      name: part.name || part.id,
      source: part.source,
      transform: part.transform,
      visible: part.visible !== false,
      locked: part.locked === true,
    })),
    measurements: doc.measurements || [],
    snap: doc.snap || { enabled: true, translateStepMm: 1, rotateStepDeg: 15 },
  };
  return JSON.stringify(normalized);
}

export function computeAssemblyDirtySignature(assemblyScene = {}, assemblyMeasurement = null) {
  const { doc } = buildAssemblyProject(assemblyScene, assemblyMeasurement);
  return computeProjectDocDirtySignature(doc);
}

// Collect every file path (sources + OpenSCAD dependencies) that should be
// watched so edits on disk trigger status updates and auto-rebuilds.
export function collectAssemblyWatchPaths(assemblyScene = {}) {
  const paths = new Set();
  for (const part of assemblyScene.parts || []) {
    if (part.source?.filePath) paths.add(part.source.filePath);
    if (part.build?.sources) {
      for (const depPath of Object.keys(part.build.sources)) {
        if (depPath) paths.add(depPath);
      }
    }
  }
  for (const entry of assemblyScene.unbuiltParts || []) {
    if (entry.source?.path) paths.add(entry.source.path);
    if (entry.build?.sources) {
      for (const depPath of Object.keys(entry.build.sources)) {
        if (depPath) paths.add(depPath);
      }
    }
  }
  return [...paths].sort();
}

// Summarize what changed between the in-memory project and an external edit on
// disk so the dirty conflict banner tells the user what differs.
export function summarizeAssemblyProjectDiff(localDoc, externalDoc) {
  const localParts = new Map((localDoc?.parts || []).map((part) => [part.id, part]));
  const externalParts = new Map((externalDoc?.parts || []).map((part) => [part.id, part]));
  const added = [];
  const removed = [];
  const moved = [];
  const changed = [];

  for (const [id, extPart] of externalParts.entries()) {
    const locPart = localParts.get(id);
    if (!locPart) {
      added.push(extPart.name || id);
      continue;
    }
    if (JSON.stringify(locPart.transform) !== JSON.stringify(extPart.transform)) {
      moved.push(extPart.name || id);
    } else if (
      JSON.stringify(locPart.source) !== JSON.stringify(extPart.source)
      || locPart.visible !== extPart.visible
      || locPart.locked !== extPart.locked
      || locPart.name !== extPart.name
    ) {
      changed.push(extPart.name || id);
    }
  }
  for (const [id, locPart] of localParts.entries()) {
    if (!externalParts.has(id)) removed.push(locPart.name || id);
  }

  const partsSummary = [];
  if (added.length) partsSummary.push(`${added.length} added (${added.join(', ')})`);
  if (removed.length) partsSummary.push(`${removed.length} removed (${removed.join(', ')})`);
  if (moved.length) partsSummary.push(`${moved.length} moved (${moved.join(', ')})`);
  if (changed.length) partsSummary.push(`${changed.length} updated (${changed.join(', ')})`);
  if (JSON.stringify(localDoc?.measurements || []) !== JSON.stringify(externalDoc?.measurements || [])) {
    partsSummary.push('measurements changed');
  }
  if (JSON.stringify(localDoc?.snap || {}) !== JSON.stringify(externalDoc?.snap || {})) {
    partsSummary.push('snap changed');
  }
  return partsSummary.length ? partsSummary.join('; ') : 'project metadata updated';
}
