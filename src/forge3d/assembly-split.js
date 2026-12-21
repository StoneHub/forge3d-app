import * as THREE from 'three';
import { buildAssemblyTransformMatrix, viewportToScadMatrix } from './assembly-transform.js';

// Plane Split tool for Assembly Mode (issue #35).
// Builds a dynamic half-space cutter sized from the target part's complete
// transformed vertex bounds along the cutting plane basis (never fixed-size
// boxes), classifies tangent/coplanar/outside planes cleanly, and keeps
// generated halves in their exact original world positions.

export const SPLIT_MODES = ['x', 'y', 'z', 'face'];
export const SPLIT_KEEP_OPTIONS = ['both', 'positive', 'negative'];

// Geometric epsilon (mm) for classifying planes tangent/coplanar with outer bounds.
export const SPLIT_COPLANAR_EPS = 1e-4;

const AXIS_NORMALS = {
  x: [1, 0, 0],
  y: [0, 1, 0],
  z: [0, 0, 1],
};

function roundVal(value, digits = 6) {
  const factor = 10 ** digits;
  const rounded = Math.round((Number(value) || 0) * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function buildPlaneBasis(normalVec) {
  const normal = normalVec.clone().normalize();
  const ref = Math.abs(normal.y) < 0.9
    ? new THREE.Vector3(0, 1, 0)
    : new THREE.Vector3(1, 0, 0);
  const u = new THREE.Vector3().crossVectors(ref, normal).normalize();
  const v = new THREE.Vector3().crossVectors(normal, u).normalize();
  return { u, v, normal };
}

function projectPartVertices(part, anchor, basis) {
  const positions = part?.geometry?.getAttribute?.('position');
  if (!positions || positions.count < 3) {
    throw new Error(`Part "${part?.name || part?.id || 'Part'}" has no triangle geometry to split.`);
  }
  const matrix = buildAssemblyTransformMatrix(part.transform);
  const point = new THREE.Vector3();
  const relative = new THREE.Vector3();

  let uMin = Infinity;
  let uMax = -Infinity;
  let vMin = Infinity;
  let vMax = -Infinity;
  let nMin = Infinity;
  let nMax = -Infinity;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < positions.count; i += 1) {
    point.fromBufferAttribute(positions, i).applyMatrix4(matrix);
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(point.z)) {
      throw new Error(`Part "${part?.name || part?.id || 'Part'}" contains non-finite coordinates.`);
    }
    if (point.x < minX) minX = point.x;
    if (point.x > maxX) maxX = point.x;
    if (point.y < minY) minY = point.y;
    if (point.y > maxY) maxY = point.y;
    if (point.z < minZ) minZ = point.z;
    if (point.z > maxZ) maxZ = point.z;

    relative.copy(point).sub(anchor);
    const uVal = relative.dot(basis.u);
    const vVal = relative.dot(basis.v);
    const nVal = relative.dot(basis.normal);
    if (uVal < uMin) uMin = uVal;
    if (uVal > uMax) uMax = uVal;
    if (vVal < vMin) vMin = vVal;
    if (vVal > vMax) vMax = vVal;
    if (nVal < nMin) nMin = nVal;
    if (nVal > nMax) nMax = nVal;
  }

  return {
    uMin,
    uMax,
    vMin,
    vMax,
    nMin,
    nMax,
    boxCenter: new THREE.Vector3((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2),
  };
}

function resolvePlaneFrame(part, spec = {}) {
  const mode = SPLIT_MODES.includes(spec.mode) ? spec.mode : 'x';
  const keep = SPLIT_KEEP_OPTIONS.includes(spec.keep) ? spec.keep : 'both';
  const offset = Number(spec.offset ?? 0);
  if (!Number.isFinite(offset)) {
    throw new Error('Split offset must be a finite number.');
  }

  let normal;
  let anchor;

  if (mode === 'face') {
    const pick = spec.facePick;
    if (!pick || !Array.isArray(pick.position) || pick.position.length !== 3 || !pick.position.every(Number.isFinite)) {
      throw new Error('Pick a surface face to define the cutting plane.');
    }
    if (!Array.isArray(pick.normal) || pick.normal.length !== 3 || !pick.normal.every(Number.isFinite)) {
      throw new Error('Picked surface is missing a valid normal.');
    }
    normal = new THREE.Vector3(...pick.normal);
    if (normal.lengthSq() < 1e-12) {
      throw new Error('Picked surface normal is degenerate.');
    }
    normal.normalize();
    anchor = new THREE.Vector3(...pick.position);
  } else {
    normal = new THREE.Vector3(...AXIS_NORMALS[mode]);
    // Compute exact world center from transformed vertices so offset=0 bisects the part.
    const tmpBasis = buildPlaneBasis(normal);
    const tmpProj = projectPartVertices(part, new THREE.Vector3(0, 0, 0), tmpBasis);
    anchor = tmpProj.boxCenter;
  }

  return { mode, keep, offset, normal, anchor };
}

export function classifySplitOffset({ nMin, nMax, offset, partName = 'Part' }) {
  const eps = SPLIT_COPLANAR_EPS;
  if (offset <= nMin - eps) {
    return {
      status: 'outside',
      emptySide: 'negative',
      canApply: false,
      statusMessage: `Plane is outside "${partName}" — adjust offset to intersect the part.`,
    };
  }
  if (Math.abs(offset - nMin) <= eps) {
    return {
      status: 'tangent',
      emptySide: 'negative',
      canApply: false,
      statusMessage: `Plane is coplanar with the outer face of "${partName}" — adjust offset to cut.`,
    };
  }
  if (offset >= nMax + eps) {
    return {
      status: 'outside',
      emptySide: 'positive',
      canApply: false,
      statusMessage: `Plane is outside "${partName}" — adjust offset to intersect the part.`,
    };
  }
  if (Math.abs(offset - nMax) <= eps) {
    return {
      status: 'tangent',
      emptySide: 'positive',
      canApply: false,
      statusMessage: `Plane is coplanar with the outer face of "${partName}" — adjust offset to cut.`,
    };
  }
  return {
    status: 'intersects',
    emptySide: null,
    canApply: true,
    statusMessage: null,
  };
}

// Compute live preview metrics and (when requested or intersecting) the full-bounds
// positive half-space box geometry and OpenSCAD representation.
// The positive half-space box covers [offset, nMax + pad] along normal and
// [uMin - pad, uMax + pad] x [vMin - pad, vMax + pad] across the plane, so:
//   positive half = intersect(part, halfSpaceCutter)
//   negative half = subtract(part, halfSpaceCutter)
export function createSplitTool(part, spec = {}, { includeGeometry = true } = {}) {
  if (!part) throw new Error('Select a part to split.');
  const { mode, keep, offset, normal, anchor } = resolvePlaneFrame(part, spec);
  const basis = buildPlaneBasis(normal);
  const proj = projectPartVertices(part, anchor, basis);
  const origin = anchor.clone().addScaledVector(basis.normal, offset);

  const uSpan = Math.max(proj.uMax - proj.uMin, 1e-3);
  const vSpan = Math.max(proj.vMax - proj.vMin, 1e-3);
  const nSpan = Math.max(proj.nMax - proj.nMin, 1e-3);
  const maxSpan = Math.max(uSpan, vSpan, nSpan);

  // Dynamic margins derived strictly from the part's full projected bounds.
  const cutterPad = Math.max(2, maxSpan * 0.25);
  const previewMargin = Math.max(3, maxSpan * 0.18);

  const uCenter = (proj.uMin + proj.uMax) / 2;
  const vCenter = (proj.vMin + proj.vMax) / 2;

  const planeCenter = origin.clone()
    .addScaledVector(basis.u, uCenter)
    .addScaledVector(basis.v, vCenter);
  const planeWidth = uSpan + 2 * previewMargin;
  const planeHeight = vSpan + 2 * previewMargin;

  const classification = classifySplitOffset({
    nMin: proj.nMin,
    nMax: proj.nMax,
    offset,
    partName: part.name || part.id || 'Part',
  });

  const offsetMin = roundVal(proj.nMin, 3);
  const offsetMax = roundVal(proj.nMax, 3);

  let geometry = null;
  let scad = null;
  let halfSpaceSize = null;

  if (includeGeometry) {
    const boxU = uSpan + 2 * cutterPad;
    const boxV = vSpan + 2 * cutterPad;
    // Extend from exact plane (n = offset) past the furthest + vertex (nMax + pad).
    const positiveExtent = Math.max(proj.nMax - offset, 0) + cutterPad;
    const boxCenter = origin.clone()
      .addScaledVector(basis.u, uCenter)
      .addScaledVector(basis.v, vCenter)
      .addScaledVector(basis.normal, positiveExtent / 2);

    const basisMatrix = new THREE.Matrix4().makeBasis(basis.u, basis.v, basis.normal);
    basisMatrix.setPosition(boxCenter);

    const indexed = new THREE.BoxGeometry(boxU, boxV, positiveExtent);
    geometry = indexed.toNonIndexed();
    indexed.dispose();
    geometry.applyMatrix4(basisMatrix);
    geometry.computeBoundingBox();

    const scadMatrix = viewportToScadMatrix().multiply(basisMatrix);
    const rows = Array.from({ length: 4 }, (_, r) => (
      Array.from({ length: 4 }, (_, c) => Number(scadMatrix.elements[c * 4 + r].toFixed(8)))
    ));
    scad = [
      '// Split half-space cutter in assembly world coordinates (Z-up, millimeters).',
      '// Positive half: intersection() { import("target.stl"); forge3d_split_halfspace(); }',
      '// Negative half: difference()   { import("target.stl"); forge3d_split_halfspace(); }',
      'module forge3d_split_halfspace() {',
      `  multmatrix(${JSON.stringify(rows)})`,
      `    cube([${Number(boxU.toFixed(8))}, ${Number(boxV.toFixed(8))}, ${Number(positiveExtent.toFixed(8))}], center=true);`,
      '}',
      'forge3d_split_halfspace();',
      '',
    ].join('\n');
    halfSpaceSize = [boxU, boxV, positiveExtent];
  }

  return {
    mode,
    keep,
    offset: roundVal(offset, 4),
    anchor: anchor.toArray().map((val) => roundVal(val, 6)),
    origin: origin.toArray().map((val) => roundVal(val, 6)),
    normal: basis.normal.toArray().map((val) => roundVal(val, 6)),
    u: basis.u.toArray().map((val) => roundVal(val, 6)),
    v: basis.v.toArray().map((val) => roundVal(val, 6)),
    planeCenter: planeCenter.toArray().map((val) => roundVal(val, 6)),
    planeWidth: roundVal(planeWidth, 4),
    planeHeight: roundVal(planeHeight, 4),
    offsetRange: { min: offsetMin, max: offsetMax },
    ...classification,
    halfSpaceSize,
    geometry,
    scad,
  };
}

export function buildSplitHalfName(baseName, side) {
  const label = baseName || 'Part';
  return side === 'positive' ? `${label} · +` : `${label} · −`;
}

// Hide the split target, retain the hidden half-space cutter, append the
// generated half/halves in their original world positions, and select the first half.
export function applyAssemblySplitResult(scene, { targetId, cutterPart, derivedParts = [] }) {
  if (!Array.isArray(derivedParts) || derivedParts.length === 0) {
    throw new Error('Split produced no output parts.');
  }
  const primaryId = derivedParts[0].id;
  return {
    ...scene,
    parts: [
      ...(scene?.parts || []).map((part) => (
        part.id === targetId ? { ...part, visible: false } : part
      )),
      ...(cutterPart ? [cutterPart] : []),
      ...derivedParts,
    ],
    selectedPartId: primaryId,
    selectedPartIds: [primaryId],
  };
}
