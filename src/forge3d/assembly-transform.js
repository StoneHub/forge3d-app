import * as THREE from 'three';

// SCAD/STL use Z-up millimeters; the interactive viewport uses Y-up.
export const scadToViewportMatrix = () => new THREE.Matrix4().makeRotationX(-Math.PI / 2);
export const viewportToScadMatrix = () => new THREE.Matrix4().makeRotationX(Math.PI / 2);

const SCAD_TO_VIEWPORT_QUATERNION = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
const VIEWPORT_TO_SCAD_QUATERNION = SCAD_TO_VIEWPORT_QUATERNION.clone().invert();

// Trim float noise so saved files and generated SCAD transforms diff cleanly.
function tidyMetric(value) {
  const rounded = Math.round(value * 1e6) / 1e6;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function vector(value, fallback) {
  return fallback.map((entry, index) => Number.isFinite(value?.[index]) ? value[index] : entry);
}

export function normalizeTransform(transform = {}) {
  return {
    position: vector(transform.position, [0, 0, 0]),
    rotation: vector(transform.rotation, [0, 0, 0]),
    scale: vector(transform.scale, [1, 1, 1]),
  };
}

function changeTransformFrame(transform, frame, fromOrder, toOrder) {
  const { position, rotation, scale } = normalizeTransform(transform);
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
    position: nextPosition.toArray().map(tidyMetric),
    rotation: [euler.x, euler.y, euler.z].map((value) => tidyMetric(THREE.MathUtils.radToDeg(value))),
    scale: [scale[0], scale[2], scale[1]].map(tidyMetric),
  };
}

// OpenSCAD rotate([x,y,z]) rotates about X, then Y, then Z: Rz·Ry·Rx, which is
// Three.js Euler order 'ZYX'.
export function viewportTransformToScad(transform) {
  return changeTransformFrame(transform, VIEWPORT_TO_SCAD_QUATERNION, 'XYZ', 'ZYX');
}

export function scadTransformToViewport(transform) {
  return changeTransformFrame(transform, SCAD_TO_VIEWPORT_QUATERNION, 'ZYX', 'XYZ');
}

function components(transform) {
  const { position, rotation, scale } = normalizeTransform(transform);
  const quaternion = new THREE.Quaternion().setFromEuler(new THREE.Euler(
    ...rotation.map(THREE.MathUtils.degToRad), 'XYZ',
  ));
  return { position: new THREE.Vector3(...position), quaternion, scale: new THREE.Vector3(...scale) };
}

export function buildAssemblyTransformMatrix(transform = {}) {
  const { position, quaternion, scale } = components(transform);
  return new THREE.Matrix4().compose(position, quaternion, scale);
}

export function applyAssemblyTransform(object, transform) {
  const { position, quaternion, scale } = components(transform);
  object.position.copy(position);
  object.quaternion.copy(quaternion);
  object.scale.copy(scale);
  object.updateMatrix();
  object.updateMatrixWorld(true);
}

export function getGeometryWorldBox(geometry, matrix) {
  const positions = geometry?.getAttribute('position');
  if (!positions) return null;
  const box = new THREE.Box3();
  const point = new THREE.Vector3();
  for (let index = 0; index < positions.count; index += 1) {
    point.fromBufferAttribute(positions, index).applyMatrix4(matrix);
    box.expandByPoint(point);
  }
  return box;
}

export function getAssemblyPartWorldBox(part) {
  return getGeometryWorldBox(part?.geometry, buildAssemblyTransformMatrix(part?.transform));
}

export function createFloorAlignedTransform(part, overrides = {}) {
  const transform = normalizeTransform({ ...part?.transform, ...overrides });
  const box = getAssemblyPartWorldBox({ ...part, transform });
  if (box && !box.isEmpty()) transform.position[1] -= box.min.y;
  return transform;
}

export function createCenteredTransform(part, overrides = {}) {
  const transform = normalizeTransform({ ...part?.transform, ...overrides });
  const box = getAssemblyPartWorldBox({ ...part, transform });
  if (box && !box.isEmpty()) {
    const center = box.getCenter(new THREE.Vector3());
    transform.position[0] -= center.x;
    transform.position[2] -= center.z;
  }
  return createFloorAlignedTransform({ ...part, transform });
}
