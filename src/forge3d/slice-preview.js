import * as THREE from 'three';
import { scadToViewportMatrix } from './assembly-transform.js';

// Colour per feature type name, as the slicer labels them in ";TYPE:" comments.
export const FEATURE_COLORS = Object.freeze({
  'External perimeter': '#ff8a3d',
  'Perimeter': '#ffd166',
  'Overhang perimeter': '#5b8def',
  'Internal infill': '#c9485b',
  'Solid infill': '#b06ce0',
  'Top solid infill': '#ef5da8',
  'Bridge infill': '#58a6e8',
  'Gap fill': '#e8e8e8',
  'Ironing': '#ff9ec7',
  'Skirt/Brim': '#33b7a0',
  'Support material': '#58d68d',
  'Support material interface': '#2e9e63',
  'Wipe tower': '#b8c06a',
  'Custom': '#8a93a6',
  'Unknown': '#8a93a6',
});

/** Feature types present in a toolpath, in drawing order, with their colours. */
export function listFeatureTypes(toolpath) {
  if (!toolpath?.types?.length) return [];
  const seen = new Set(toolpath.types);
  return (toolpath.typeNames || [])
    .map((name, index) => ({ name, index, color: FEATURE_COLORS[name] || FEATURE_COLORS.Unknown }))
    .filter((entry) => seen.has(entry.index));
}

/**
 * Where slicer coordinates sit in model space. The slicer centres the part on
 * the bed and rests it on Z0, so shifting by this offset lays the layers over
 * the model exactly where it already is. All values are Z-up millimetres.
 */
export function slicePlacement(modelBox, bedCenter = [0, 0]) {
  if (!modelBox) return { offset: [0, 0, 0], bedOrigin: [0, 0, 0] };
  const centerX = (modelBox.min.x + modelBox.max.x) / 2;
  const centerY = (modelBox.min.y + modelBox.max.y) / 2;
  return {
    offset: [centerX - bedCenter[0], centerY - bedCenter[1], modelBox.min.z],
    bedOrigin: [centerX, centerY, modelBox.min.z],
  };
}

/** Number of line vertices to draw so that layers 1..layer are visible. */
export function drawCountForLayer(toolpath, layer) {
  const ends = toolpath?.layerEnds;
  if (!ends?.length) return 0;
  const index = Math.min(ends.length, Math.max(1, Math.round(layer))) - 1;
  return ends[index] * 2;
}

/**
 * One LineSegments for the whole print. Segments are already ordered by layer,
 * so the layer slider only has to change the draw range.
 */
export function createSlicePreview(toolpath, { modelBox = null, bedCenter = [0, 0] } = {}) {
  if (!toolpath?.segmentCount) return null;
  const positions = toolpath.positions instanceof Float32Array ? toolpath.positions : Float32Array.from(toolpath.positions);
  const colors = new Float32Array(toolpath.segmentCount * 6);
  const palette = (toolpath.typeNames || []).map((name) => new THREE.Color(FEATURE_COLORS[name] || FEATURE_COLORS.Unknown));
  const fallback = new THREE.Color(FEATURE_COLORS.Unknown);
  for (let segment = 0; segment < toolpath.segmentCount; segment += 1) {
    const color = palette[toolpath.types[segment]] || fallback;
    colors.set([color.r, color.g, color.b, color.r, color.g, color.b], segment * 6);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ vertexColors: true }));
  lines.frustumCulled = false;

  const { offset } = slicePlacement(modelBox, bedCenter);
  lines.applyMatrix4(new THREE.Matrix4().makeTranslation(offset[0], offset[1], offset[2]));
  lines.applyMatrix4(scadToViewportMatrix());
  lines.userData = { forgeExcludeFromExport: true, slicePreview: true, toolpath };
  return lines;
}

export function setSlicePreviewLayer(lines, layer) {
  if (!lines?.geometry) return;
  lines.geometry.setDrawRange(0, drawCountForLayer(lines.userData.toolpath, layer));
}
