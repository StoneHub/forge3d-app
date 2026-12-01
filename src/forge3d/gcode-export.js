// GRBL G-code export for 2.5D parts (flat floors, vertical walls).
//
// The rendered mesh is sliced into depth bands. Each band's floor gets pocket
// passes where material must be cleared above a lower surface (a rabbet or
// ledge), and the deepest footprint gets through-cut profile passes with
// holding tabs. Every pass is checked against the material it must keep before
// any G-code is written.
//
// Coordinates: millimetres, Z-up. Z0 is the top of the stock, which must be
// the same thickness as the model. X0 Y0 is chosen by `origin`.

import {
  loopBounds,
  loopInsideAny,
  loopLength,
  offsetLoop,
  pathClearance,
  pointInPolygon,
  pointInRegion,
  sectionArea,
  sectionMesh,
} from './cam-geometry.js';

/** Starting values for a FoxAlien-class GRBL router cutting wood with a 1/8" flat end mill. */
export const DEFAULT_GCODE_SETTINGS = Object.freeze({
  toolDiameterMm: 3.175,
  stepDownMm: 1.0,
  stepOverPercent: 40,
  feedRateMmMin: 800,
  plungeRateMmMin: 250,
  spindleRpm: 10000,
  spindleDwellSec: 2,
  safeZMm: 5,
  throughOvercutMm: 0.2,
  tabsPerLoop: 4,
  tabWidthMm: 6,
  tabHeightMm: 1.5,
  tabsOnInnerCuts: true,
  direction: 'conventional',
  origin: 'bottom-left',
  flip: false,
});

const LIMITS = {
  toolDiameterMm: [0.1, 25],
  stepDownMm: [0.05, 25],
  stepOverPercent: [10, 50],
  feedRateMmMin: [10, 10000],
  plungeRateMmMin: [5, 5000],
  spindleRpm: [0, 60000],
  spindleDwellSec: [0, 30],
  safeZMm: [1, 100],
  throughOvercutMm: [0, 5],
  tabsPerLoop: [0, 20],
  tabWidthMm: [0.5, 100],
  tabHeightMm: [0.1, 50],
};

const RAPID_ESTIMATE_MM_MIN = 1500;
const APPROACH_CLEARANCE_MM = 1;
const LEVEL_TOLERANCE = 1e-4;
const MAX_LEVELS = 120;
const CLEARANCE_TOLERANCE = 1e-3;

export class GcodeExportError extends Error {}

export function normalizeGcodeSettings(input = {}) {
  const settings = { ...DEFAULT_GCODE_SETTINGS };
  for (const [key, value] of Object.entries(input || {})) {
    if (!(key in DEFAULT_GCODE_SETTINGS)) continue;
    settings[key] = value;
  }
  for (const [key, [min, max]] of Object.entries(LIMITS)) {
    const value = Number(settings[key]);
    if (!Number.isFinite(value) || value < min || value > max) {
      throw new GcodeExportError(`${key} must be a number from ${min} to ${max}.`);
    }
    settings[key] = value;
  }
  if (!Number.isInteger(settings.tabsPerLoop)) throw new GcodeExportError('tabsPerLoop must be a whole number.');
  if (!['conventional', 'climb'].includes(settings.direction)) throw new GcodeExportError('direction must be "conventional" or "climb".');
  if (!['bottom-left', 'center', 'model'].includes(settings.origin)) throw new GcodeExportError('origin must be "bottom-left", "center" or "model".');
  settings.flip = Boolean(settings.flip);
  settings.tabsOnInnerCuts = Boolean(settings.tabsOnInnerCuts);
  return settings;
}

function prepareTriangles(vertices, settings) {
  if (!vertices || vertices.length < 9 || vertices.length % 9 !== 0) throw new GcodeExportError('No triangles to machine.');
  const out = new Float64Array(vertices.length);
  for (let i = 0; i < vertices.length; i += 3) {
    const x = vertices[i]; const y = vertices[i + 1]; const z = vertices[i + 2];
    if (![x, y, z].every(Number.isFinite)) throw new GcodeExportError('Mesh contains invalid coordinates.');
    // Flip = turn the part over about the Y axis so its back faces the cutter.
    out[i] = settings.flip ? -x : x;
    out[i + 1] = y;
    out[i + 2] = settings.flip ? -z : z;
  }
  let minX = Infinity; let minY = Infinity; let minZ = Infinity;
  let maxX = -Infinity; let maxY = -Infinity; let maxZ = -Infinity;
  for (let i = 0; i < out.length; i += 3) {
    minX = Math.min(minX, out[i]); maxX = Math.max(maxX, out[i]);
    minY = Math.min(minY, out[i + 1]); maxY = Math.max(maxY, out[i + 1]);
    minZ = Math.min(minZ, out[i + 2]); maxZ = Math.max(maxZ, out[i + 2]);
  }
  const shiftX = settings.origin === 'bottom-left' ? -minX : settings.origin === 'center' ? -(minX + maxX) / 2 : 0;
  const shiftY = settings.origin === 'bottom-left' ? -minY : settings.origin === 'center' ? -(minY + maxY) / 2 : 0;
  for (let i = 0; i < out.length; i += 3) {
    out[i] += shiftX; out[i + 1] += shiftY; out[i + 2] -= maxZ;
  }
  return { triangles: out, thickness: maxZ - minZ, size: [maxX - minX, maxY - minY] };
}

function vertexLevels(triangles) {
  const values = [];
  for (let i = 2; i < triangles.length; i += 3) values.push(triangles[i]);
  values.sort((a, b) => b - a);
  const levels = [];
  for (const value of values) {
    const last = levels[levels.length - 1];
    if (last && last.min - value <= LEVEL_TOLERANCE) last.min = value;
    else levels.push({ max: value, min: value });
  }
  return levels;
}

function countSlopedFaces(triangles) {
  let sloped = 0;
  for (let i = 0; i < triangles.length; i += 9) {
    const ux = triangles[i + 3] - triangles[i]; const uy = triangles[i + 4] - triangles[i + 1]; const uz = triangles[i + 5] - triangles[i + 2];
    const vx = triangles[i + 6] - triangles[i]; const vy = triangles[i + 7] - triangles[i + 1]; const vz = triangles[i + 8] - triangles[i + 2];
    const nx = uy * vz - uz * vy; const ny = uz * vx - ux * vz; const nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz);
    if (!length) continue;
    const vertical = Math.abs(nz) / length;
    if (vertical > 1e-4 && vertical < 1 - 1e-6) sloped++;
  }
  return sloped;
}

function sameSection(a, b) {
  if (a.loops.length !== b.loops.length) return false;
  const signature = (loop) => {
    const bounds = loopBounds(loop.points);
    return [loop.hole ? 1 : 0, loop.area, bounds.minX, bounds.minY, bounds.maxX, bounds.maxY];
  };
  const left = a.loops.map(signature).sort((x, y) => x[1] - y[1]);
  const right = b.loops.map(signature).sort((x, y) => x[1] - y[1]);
  return left.every((sig, i) => sig.every((value, j) => Math.abs(value - right[i][j]) <= 1e-4 * Math.max(1, Math.abs(value))));
}

function sectionContains(outer, inner) {
  const onEdge = (point, loops) => pathClearance([point, point], loops, { closed: false }) <= 1e-3;
  // The shallower section's outline must sit inside, or on, the deeper one...
  for (const loop of inner.loops) {
    for (const point of loop.points) {
      if (!pointInRegion(point, outer.loops) && !onEdge(point, outer.loops)) return false;
    }
  }
  // ...and no part of the deeper outline (such as a hole that only exists
  // lower down) may sit inside the shallower material.
  for (const loop of outer.loops) {
    for (const point of loop.points) {
      if (pointInRegion(point, inner.loops) && !onEdge(point, inner.loops)) return false;
    }
  }
  return true;
}

/** Splits the part into depth bands whose cross-section does not change. */
function buildBands(triangles) {
  const levels = vertexLevels(triangles);
  if (levels.length < 2) throw new GcodeExportError('The model has no height to machine.');
  if (levels.length > MAX_LEVELS) {
    throw new GcodeExportError(`The model has ${levels.length} distinct heights. G-code export supports 2.5D parts with flat floors and vertical walls.`);
  }
  const bands = [];
  for (let i = 0; i < levels.length - 1; i++) {
    const top = levels[i].max;
    const floor = levels[i + 1].max;
    const gap = levels[i].min - floor;
    // Slice just above the band's floor, where the section is widest for a
    // part with no undercuts. Sloped walls then become vertical walls at their
    // widest point, which never cuts into the part.
    const height = floor + Math.min(1e-3, gap / 2);
    const section = sectionMesh(triangles, height);
    if (section.openChains) throw new GcodeExportError(`The mesh is not closed at Z=${(height).toFixed(3)} mm. Re-render with a Final render and try again.`);
    if (!section.loops.length) throw new GcodeExportError(`The part has no material at Z=${height.toFixed(3)} mm. G-code export needs one solid part from top to bottom.`);
    const previous = bands[bands.length - 1];
    if (previous && sameSection(previous.section, section)) previous.floor = floor;
    else bands.push({ top, floor, section });
  }
  for (let i = 0; i < bands.length - 1; i++) {
    if (!sectionContains(bands[i + 1].section, bands[i].section)) {
      throw new GcodeExportError('undercut');
    }
  }
  return bands;
}

function stepDepths(from, to, stepDown) {
  const span = from - to;
  if (span <= 1e-9) return [];
  const count = Math.max(1, Math.ceil(span / stepDown - 1e-9));
  return Array.from({ length: count }, (_, i) => from - (span * (i + 1)) / count);
}

function requireOffset(loop, distance, what) {
  const result = offsetLoop(loop, distance);
  if (result.points) return result.points;
  throw new GcodeExportError(`The tool does not fit ${what}. Use a smaller tool diameter or widen the feature.`);
}

function checkClearance(path, keepLoops, radius) {
  if (pointInRegion(path[0], keepLoops)) return false;
  return pathClearance(path, keepLoops) >= radius - CLEARANCE_TOLERANCE;
}

/** Concentric rings that clear material outside `loop` that a deeper surface still holds. */
function pocketRings(loop, band, deepest, settings, warnings) {
  const radius = settings.toolDiameterMm / 2;
  const stepOver = (settings.toolDiameterMm * settings.stepOverPercent) / 100;
  const freeHoles = deepest.loops.filter((entry) => entry.hole).map((entry) => entry.points);
  const deepestBoundaries = deepest.loops.map((entry) => entry.points);
  let container = null;
  if (!loop.hole) {
    // Probe just inside the material next to the loop's first edge; the loop's
    // own vertices may sit exactly on the deeper outline.
    const [a, b] = loop.points;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const probe = [(a[0] + b[0]) / 2 - ((b[1] - a[1]) / length) * 1e-3, (a[1] + b[1]) / 2 + ((b[0] - a[0]) / length) * 1e-3];
    container = deepest.loops.find((entry) => !entry.hole && pointInPolygon(probe, entry.points));
    if (!container) throw new GcodeExportError('A raised area sits outside the part footprint, which this export cannot machine.');
  }
  const covered = (distance) => {
    const reach = offsetLoop(loop.points, distance);
    if (!reach.points) return Boolean(reach.collapsed);
    if (loop.hole) return loopInsideAny(reach.points, freeHoles, deepestBoundaries);
    return loopInsideAny(container.points, [reach.points], [reach.points]);
  };
  if (covered(CLEARANCE_TOLERANCE)) return [];

  const rings = [];
  for (let k = 0; k < 5000; k++) {
    const distance = radius + k * stepOver;
    const ring = offsetLoop(loop.points, distance);
    if (ring.collapsed && k > 0) break;
    if (!ring.points) {
      if (k === 0) throw new GcodeExportError('The tool does not fit a pocket or rabbet. Use a smaller tool diameter.');
      warnings.add('A pocket narrows in a way the clearing passes cannot follow; check the preview for uncut material.');
      break;
    }
    if (!checkClearance(ring.points, band.section.loops, radius)) {
      if (k === 0) throw new GcodeExportError('The tool does not fit a pocket or rabbet without cutting into the part. Use a smaller tool diameter.');
      warnings.add('A pocket pass was dropped because it came too close to the part; check the preview for uncut material.');
      break;
    }
    rings.push(ring.points);
    if (covered(distance + radius - CLEARANCE_TOLERANCE)) break;
  }
  // Cut from the middle outward so the wall pass comes last.
  return rings.reverse();
}

function orientPath(path, settings) {
  // Loops keep material on their left. With a clockwise (M3) spindle that is
  // conventional milling; reversing gives climb milling.
  if (settings.direction === 'conventional') return path;
  return [path[0], ...path.slice(1).reverse()];
}

function tabWindows(path, settings) {
  const count = settings.tabsPerLoop;
  if (!count) return [];
  const length = loopLength(path);
  const window = settings.tabWidthMm + settings.toolDiameterMm;
  const fit = Math.min(count, Math.floor(length / (2 * window)));
  if (fit < 1) return [];
  return Array.from({ length: fit }, (_, i) => {
    const center = ((i + 0.5) * length) / fit;
    return [center - window / 2, center + window / 2];
  });
}

/** Expands a closed 2D path into 3D points, lifting to tabTop inside tab windows. */
function pathWithTabs(path, depth, tabTop, windows) {
  const closed = [...path, path[0]];
  const breaks = [];
  let travelled = 0;
  for (let i = 0; i < closed.length - 1; i++) {
    const a = closed[i]; const b = closed[i + 1];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const marks = [];
    for (const [start, end] of windows) {
      for (const mark of [start, end]) if (mark > travelled && mark < travelled + length) marks.push(mark);
    }
    marks.sort((x, y) => x - y);
    for (const mark of marks) {
      const t = (mark - travelled) / length;
      breaks.push({ point: [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], at: mark });
    }
    travelled += length;
    breaks.push({ point: b, at: travelled });
  }
  const inTab = (at) => windows.some(([start, end]) => at > start + 1e-9 && at < end - 1e-9);
  const out = [];
  let previous = { at: 0, z: depth };
  for (const entry of breaks) {
    const z = inTab((previous.at + entry.at) / 2) ? tabTop : depth;
    if (z !== previous.z) out.push({ x: out.length ? out[out.length - 1].x : path[0][0], y: out.length ? out[out.length - 1].y : path[0][1], z, vertical: true });
    out.push({ x: entry.point[0], y: entry.point[1], z });
    previous = { at: entry.at, z };
  }
  return out;
}

/**
 * Plans every pass for a 2.5D part.
 * @param {Float32Array|number[]} vertices Z-up millimetre triangles (9 numbers each)
 */
export function planGcodeJob(vertices, rawSettings = {}) {
  const settings = normalizeGcodeSettings(rawSettings);
  const prepared = prepareTriangles(vertices, settings);
  let bands;
  try {
    bands = buildBands(prepared.triangles);
  } catch (error) {
    if (error.message !== 'undercut') throw error;
    let flippedWorks = false;
    try {
      buildBands(prepareTriangles(vertices, { ...settings, flip: !settings.flip }).triangles);
      flippedWorks = true;
    } catch (_) { /* neither side works */ }
    throw new GcodeExportError(flippedWorks
      ? `The part has undercuts when cut from the ${settings.flip ? 'back' : 'top'}. Turn ${settings.flip ? 'off' : 'on'} "Cut from the back (flip)" and export again.`
      : 'The part has undercuts from both sides. G-code export needs every feature reachable from one side.');
  }

  const warnings = new Set();
  if (countSlopedFaces(prepared.triangles)) {
    warnings.add('Sloped or curved faces were found. They are cut as vertical walls at their widest point, so slopes and chamfers are not machined.');
  }
  const radius = settings.toolDiameterMm / 2;
  const thickness = prepared.thickness;
  if (settings.tabHeightMm >= thickness) throw new GcodeExportError('Tab height must be less than the part thickness.');
  if (settings.stepDownMm > settings.toolDiameterMm) warnings.add('Step-down is deeper than the tool diameter; that is aggressive for a hobby router.');

  const deepest = bands[bands.length - 1].section;
  const passes = [];

  // 1. Pockets: clear material above each lower surface, band by band.
  for (let b = 0; b < bands.length - 1; b++) {
    const band = bands[b];
    const loopRings = band.section.loops.map((loop) => pocketRings(loop, band, deepest, settings, warnings));
    for (const depth of stepDepths(band.top, band.floor, settings.stepDownMm)) {
      loopRings.forEach((rings, loopIndex) => {
        rings.forEach((ring, ringIndex) => {
          passes.push({ kind: 'pocket', loopId: `pocket-${b}-${loopIndex}-${ringIndex}`, path: orientPath(ring, settings), depth });
        });
      });
    }
  }

  // 2. Through-cut profiles around the deepest footprint: inner cut-outs first,
  // then the outside, so the part stays held while the windows are cut.
  const bottom = -thickness - settings.throughOvercutMm;
  const tabTop = -thickness + settings.tabHeightMm;
  const profileLoops = [...deepest.loops.filter((loop) => loop.hole), ...deepest.loops.filter((loop) => !loop.hole)];
  profileLoops.forEach((loop, loopIndex) => {
    const path = orientPath(requireOffset(loop.points, radius, loop.hole ? 'an inside cut-out' : 'the outside profile'), settings);
    if (!checkClearance(path, deepest.loops, radius)) {
      throw new GcodeExportError('The profile pass would cut into the part. Use a smaller tool diameter.');
    }
    const tabbed = loop.hole ? settings.tabsOnInnerCuts : true;
    const windows = tabbed ? tabWindows(path, settings) : [];
    if (tabbed && settings.tabsPerLoop && !windows.length) {
      warnings.add('A cut-out is too short for holding tabs, so it is cut free without tabs. Hold the piece down before the last pass.');
    }
    for (const depth of stepDepths(0, bottom, settings.stepDownMm)) {
      passes.push({
        kind: loop.hole ? 'inside profile' : 'outside profile',
        loopId: `profile-${loopIndex}`,
        path,
        depth,
        windows: depth < tabTop - 1e-9 ? windows : [],
        tabTop,
      });
    }
  });

  return { settings, passes, warnings: [...warnings], thickness, size: prepared.size, bands: bands.length, bottom };
}

const fmt = (value) => {
  const rounded = Math.round(value * 1000) / 1000;
  return (Object.is(rounded, -0) || rounded === 0 ? 0 : rounded).toFixed(3);
};

/**
 * Generates a GRBL program for a 2.5D part.
 * @returns {{ gcode: string, summary: object, warnings: string[] }}
 */
export function generateGrblGcode(vertices, rawSettings = {}, { title = 'part' } = {}) {
  const plan = planGcodeJob(vertices, rawSettings);
  const { settings, passes } = plan;
  const lines = [];
  const stats = { feedMm: 0, plungeMm: 0, rapidMm: 0 };
  const travel = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity, minZ: Infinity };
  let position = { x: 0, y: 0, z: null };
  let feed = null;

  const track = (x, y, z) => {
    travel.minX = Math.min(travel.minX, x); travel.maxX = Math.max(travel.maxX, x);
    travel.minY = Math.min(travel.minY, y); travel.maxY = Math.max(travel.maxY, y);
    travel.minZ = Math.min(travel.minZ, z);
  };
  const rapid = (target) => {
    const next = { ...position, ...target };
    const words = ['G0'];
    if (target.x !== undefined) words.push(`X${fmt(next.x)}`);
    if (target.y !== undefined) words.push(`Y${fmt(next.y)}`);
    if (target.z !== undefined) words.push(`Z${fmt(next.z)}`);
    if (position.z !== null) stats.rapidMm += Math.hypot(next.x - position.x, next.y - position.y, next.z - position.z);
    lines.push(words.join(' '));
    position = next;
  };
  const cut = (target, rate) => {
    const next = { ...position, ...target };
    const words = ['G1'];
    if (fmt(next.x) !== fmt(position.x)) words.push(`X${fmt(next.x)}`);
    if (fmt(next.y) !== fmt(position.y)) words.push(`Y${fmt(next.y)}`);
    if (fmt(next.z) !== fmt(position.z)) words.push(`Z${fmt(next.z)}`);
    if (words.length === 1) return;
    if (rate !== feed) { words.push(`F${Math.round(rate)}`); feed = rate; }
    const length = Math.hypot(next.x - position.x, next.y - position.y, next.z - position.z);
    if (rate === settings.plungeRateMmMin) stats.plungeMm += length; else stats.feedMm += length;
    lines.push(words.join(' '));
    track(next.x, next.y, next.z);
    position = next;
  };

  const safeTitle = String(title).replace(/[^\w .-]/g, '').slice(0, 40) || 'part';
  const header = [
    `; Forge3D GRBL export: ${safeTitle}`,
    '; Units mm. Z0 = top of stock. Check before cutting.',
    `; X0 Y0 = ${settings.origin === 'bottom-left' ? 'front-left corner of the part' : settings.origin === 'center' ? 'centre of the part' : 'model origin'}${settings.flip ? ' (part flipped)' : ''}`,
    `; Stock thickness must be ${fmt(plan.thickness)} mm`,
    `; Part ${fmt(plan.size[0])} x ${fmt(plan.size[1])} mm`,
    `; Tool ${fmt(settings.toolDiameterMm)} mm flat end mill`,
    `; Feed ${settings.feedRateMmMin} plunge ${settings.plungeRateMmMin} mm/min`,
    `; Step-down ${fmt(settings.stepDownMm)} mm, ${settings.direction} milling`,
    `; Spindle S${Math.round(settings.spindleRpm)} (scaled by GRBL $30)`,
    `; Cut depth ${fmt(-plan.bottom)} mm incl. ${fmt(settings.throughOvercutMm)} overcut`,
    settings.tabsPerLoop ? `; Tabs ${settings.tabsPerLoop}/loop, ${fmt(settings.tabWidthMm)} wide, ${fmt(settings.tabHeightMm)} tall` : '; No holding tabs',
  ];
  lines.push(...header);
  lines.push('G90 G94 G17');
  lines.push('G21');
  rapid({ z: settings.safeZMm });
  lines.push(`M3 S${Math.round(settings.spindleRpm)}`);
  if (settings.spindleDwellSec > 0) lines.push(`G4 P${settings.spindleDwellSec}`);

  let previousLoop = null;
  let currentKind = null;
  const operations = new Map();
  for (const pass of passes) {
    const start = pass.path[0];
    const continuing = previousLoop === pass.loopId && fmt(position.x) === fmt(start[0]) && fmt(position.y) === fmt(start[1]);
    if (pass.kind !== currentKind) { lines.push(`; ${pass.kind}`); currentKind = pass.kind; }
    if (!continuing) {
      if (position.z !== settings.safeZMm) rapid({ z: settings.safeZMm });
      rapid({ x: start[0], y: start[1] });
      rapid({ z: Math.min(APPROACH_CLEARANCE_MM, settings.safeZMm) });
    }
    const points = pass.windows?.length
      ? pathWithTabs(pass.path, pass.depth, pass.tabTop, pass.windows)
      : [...pass.path.slice(1), pass.path[0]].map(([x, y]) => ({ x, y, z: pass.depth }));
    cut({ z: pass.depth }, settings.plungeRateMmMin);
    for (const point of points) {
      if (point.vertical) cut({ z: point.z }, settings.plungeRateMmMin);
      else cut({ x: point.x, y: point.y, z: point.z }, point.z !== position.z ? settings.plungeRateMmMin : settings.feedRateMmMin);
    }
    previousLoop = pass.loopId;
    const op = operations.get(pass.kind) || { passes: 0, deepestMm: 0 };
    op.passes++; op.deepestMm = Math.max(op.deepestMm, -pass.depth);
    operations.set(pass.kind, op);
  }

  rapid({ z: settings.safeZMm });
  lines.push('M5');
  rapid({ x: 0, y: 0 });
  lines.push('M2');

  const minutes = stats.feedMm / settings.feedRateMmMin + stats.plungeMm / settings.plungeRateMmMin + stats.rapidMm / RAPID_ESTIMATE_MM_MIN;
  const summary = {
    thicknessMm: plan.thickness,
    partSizeMm: plan.size,
    cutDepthMm: -plan.bottom,
    toolTravelMm: { x: [travel.minX, travel.maxX], y: [travel.minY, travel.maxY], z: [travel.minZ, settings.safeZMm] },
    operations: Object.fromEntries(operations),
    estimatedMinutes: minutes,
    lineCount: lines.length,
  };
  return { gcode: `${lines.join('\n')}\n`, summary, warnings: plan.warnings };
}
