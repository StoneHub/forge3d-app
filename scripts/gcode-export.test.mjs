import assert from 'node:assert/strict';
import test from 'node:test';
import { generateGrblGcode, planGcodeJob, GcodeExportError, DEFAULT_GCODE_SETTINGS } from '../src/forge3d/gcode-export.js';
import { offsetLoop, signedArea, sectionMesh } from '../src/forge3d/cam-geometry.js';

// ── Mesh helpers: vertical walls around loops (material on the left) ─────────
const rect = (x0, y0, x1, y1, hole = false) => {
  const loop = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  return hole ? loop.reverse() : loop;
};
function walls(loop, z0, z1, out = []) {
  for (let i = 0; i < loop.length; i++) {
    const [px, py] = loop[i];
    const [qx, qy] = loop[(i + 1) % loop.length];
    out.push(px, py, z0, qx, qy, z0, qx, qy, z1);
    out.push(px, py, z0, qx, qy, z1, px, py, z1);
  }
  return out;
}
function prism(loops, z0, z1, out = []) {
  for (const loop of loops) walls(loop, z0, z1, out);
  return out;
}
// Sloped walls between two loops with matching vertex counts.
function frustum(bottom, top, z0, z1, out = []) {
  for (let i = 0; i < bottom.length; i++) {
    const a = bottom[i]; const b = bottom[(i + 1) % bottom.length];
    const c = top[(i + 1) % top.length]; const d = top[i];
    out.push(a[0], a[1], z0, b[0], b[1], z0, c[0], c[1], z1);
    out.push(a[0], a[1], z0, c[0], c[1], z1, d[0], d[1], z1);
  }
  return out;
}

const OUTER = rect(0, 0, 120, 100);
const WINDOW = rect(20, 20, 100, 80, true);
const RABBET = rect(15, 15, 105, 85, true);
const throughFrame = () => new Float32Array(prism([OUTER, WINDOW], 0, 12));
const rabbetOnTop = () => new Float32Array([...prism([OUTER, WINDOW], 0, 6), ...prism([OUTER, RABBET], 6, 12)]);
const rabbetOnBack = () => new Float32Array([...prism([OUTER, RABBET], 0, 6), ...prism([OUTER, WINDOW], 6, 12)]);

// ── A small GRBL simulator: heightmap of the lowest point the cutter reached ──
function simulate(gcode, toolDiameter, { cell = 0.25, bounds = [-10, -10, 130, 110] } = {}) {
  const [minX, minY, maxX, maxY] = bounds;
  const cols = Math.ceil((maxX - minX) / cell);
  const rows = Math.ceil((maxY - minY) / cell);
  const height = new Float64Array(cols * rows).fill(0);
  const radius = toolDiameter / 2 - 0.01;
  const reach = Math.ceil(radius / cell) + 1;
  const stamp = (x, y, z) => {
    if (z >= 0) return;
    const cx = Math.round((x - minX) / cell); const cy = Math.round((y - minY) / cell);
    for (let j = cy - reach; j <= cy + reach; j++) {
      for (let i = cx - reach; i <= cx + reach; i++) {
        if (i < 0 || j < 0 || i >= cols || j >= rows) continue;
        const px = minX + i * cell; const py = minY + j * cell;
        if (Math.hypot(px - x, py - y) <= radius) {
          const k = j * cols + i;
          if (z < height[k]) height[k] = z;
        }
      }
    }
  };
  let pos = { x: 0, y: 0, z: 0 };
  let motion = null;
  const rapids = [];
  for (const raw of gcode.split('\n')) {
    const line = raw.split(';')[0].trim();
    if (!line) continue;
    const words = Object.fromEntries([...line.matchAll(/([A-Z])(-?\d+(?:\.\d+)?)/g)].map((m) => [m[1], Number(m[2])]));
    if (words.G === 0 || words.G === 1) motion = words.G;
    if (!('X' in words || 'Y' in words || 'Z' in words)) continue;
    const next = { x: words.X ?? pos.x, y: words.Y ?? pos.y, z: words.Z ?? pos.z };
    if (motion === 0) rapids.push({ from: pos, to: next });
    if (motion === 1) {
      const length = Math.hypot(next.x - pos.x, next.y - pos.y, next.z - pos.z);
      const steps = Math.max(1, Math.ceil(length / 0.2));
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        stamp(pos.x + t * (next.x - pos.x), pos.y + t * (next.y - pos.y), pos.z + t * (next.z - pos.z));
      }
    }
    pos = next;
  }
  const at = (x, y) => height[Math.round((y - minY) / cell) * cols + Math.round((x - minX) / cell)];
  return { at, rapids, cols, rows, cell, minX, minY };
}

const inRect = (x, y, [x0, y0, x1, y1]) => x > x0 && x < x1 && y > y0 && y < y1;
const nearRectEdge = (x, y, [x0, y0, x1, y1], margin) => inRect(x, y, [x0 - margin, y0 - margin, x1 + margin, y1 + margin])
  && !inRect(x, y, [x0 + margin, y0 + margin, x1 - margin, y1 - margin]);

function eachCell(sim, fn) {
  for (let j = 0; j < sim.rows; j++) {
    for (let i = 0; i < sim.cols; i++) fn(sim.minX + i * sim.cell, sim.minY + j * sim.cell);
  }
}

function assertWellFormed(gcode) {
  const lines = gcode.trim().split('\n');
  for (const line of lines) assert.ok(line.length < 80, `GRBL line too long: ${line}`);
  for (const line of lines) assert.doesNotMatch(line, /NaN|Infinity/);
  const firstMotion = lines.findIndex((line) => /^G[01] /.test(line));
  assert.ok(lines.indexOf('G21') > -1 && lines.indexOf('G21') < firstMotion, 'G21 before motion');
  assert.ok(lines.indexOf('G90 G94 G17') < firstMotion, 'absolute mode before motion');
  const spindleOn = lines.findIndex((line) => line.startsWith('M3 S'));
  const firstCut = lines.findIndex((line) => line.startsWith('G1 '));
  assert.ok(spindleOn > -1 && spindleOn < firstCut, 'spindle starts before cutting');
  const lastCut = lines.length - 1 - [...lines].reverse().findIndex((line) => line.startsWith('G1 '));
  assert.ok(lines.indexOf('M5') > lastCut, 'spindle stops after cutting');
  assert.equal(lines[lines.length - 1], 'M2');
}

function assertSafeRapids(sim, safeZ) {
  for (const { from, to } of sim.rapids) {
    assert.ok(to.z >= 0, `rapid below stock top: Z${to.z}`);
    const movesXY = from.x !== to.x || from.y !== to.y;
    if (movesXY) assert.ok(from.z >= safeZ - 1e-9 && to.z >= safeZ - 1e-9, 'XY rapids only at safe Z');
  }
}

// ── Geometry ─────────────────────────────────────────────────────────────────
test('section of a frame gives one outer loop and one hole with material on the left', () => {
  const section = sectionMesh(throughFrame(), 5);
  assert.equal(section.openChains, 0);
  const outer = section.loops.find((loop) => !loop.hole);
  const hole = section.loops.find((loop) => loop.hole);
  assert.ok(Math.abs(outer.area - 12000) < 1e-6);
  assert.ok(Math.abs(hole.area + 4800) < 1e-6);
});

test('offsets round convex corners and keep concave corners sharp', () => {
  const grown = offsetLoop(rect(0, 0, 10, 10), 2).points;
  const expected = 100 + 4 * 20 + Math.PI * 4;
  assert.ok(Math.abs(signedArea(grown) - expected) < 0.2, `area ${signedArea(grown)}`);
  const shrunkHole = offsetLoop(rect(0, 0, 10, 10, true), 2).points;
  assert.ok(Math.abs(signedArea(shrunkHole) + 36) < 1e-9);
  assert.ok(offsetLoop(rect(0, 0, 10, 10, true), 5.5).collapsed);
});

// ── Planning and G-code ──────────────────────────────────────────────────────
test('through frame: profiles only, cut through with tabs, never touching the part', () => {
  const settings = { ...DEFAULT_GCODE_SETTINGS };
  const { gcode, summary, warnings } = generateGrblGcode(throughFrame(), settings, { title: 'frame' });
  assertWellFormed(gcode);
  assert.deepEqual(warnings, []);
  assert.deepEqual(Object.keys(summary.operations).sort(), ['inside profile', 'outside profile']);
  assert.ok(Math.abs(summary.thicknessMm - 12) < 1e-6);
  assert.ok(Math.abs(summary.cutDepthMm - 12.2) < 1e-6);
  assert.match(gcode, /Stock thickness must be 12\.000 mm/);

  const sim = simulate(gcode, settings.toolDiameterMm);
  assertSafeRapids(sim, settings.safeZMm);
  const tabTop = -12 + settings.tabHeightMm;
  let partCells = 0; let throughRing = 0; let throughCut = 0; let tabCells = 0;
  eachCell(sim, (x, y) => {
    const inPart = inRect(x, y, [0, 0, 120, 100]) && !inRect(x, y, [20, 20, 100, 80]);
    if (inPart) {
      partCells++;
      assert.ok(sim.at(x, y) >= -1e-9, `part cut at ${x},${y}`);
    }
    // A thin ring just outside the outer edge must be cut through, except at tabs.
    const ring = nearRectEdge(x, y, [-0.6, -0.6, 120.6, 100.6], 0.15);
    if (ring) {
      throughRing++;
      if (sim.at(x, y) <= -12.2 + 1e-6) throughCut++;
      else if (Math.abs(sim.at(x, y) - tabTop) < 1e-6) tabCells++;
    }
  });
  assert.ok(partCells > 1000);
  assert.ok(throughCut / throughRing > 0.85, `through fraction ${throughCut / throughRing}`);
  assert.ok(tabCells > 0, 'holding tabs are left on the outside profile');
});

test('rabbet on top is pocketed to its floor without cutting the frame', () => {
  const settings = { ...DEFAULT_GCODE_SETTINGS };
  const { gcode, summary } = generateGrblGcode(rabbetOnTop(), settings);
  assertWellFormed(gcode);
  assert.ok(summary.operations.pocket.passes > 0);
  assert.ok(Math.abs(summary.operations.pocket.deepestMm - 6) < 1e-6);

  const sim = simulate(gcode, settings.toolDiameterMm);
  assertSafeRapids(sim, settings.safeZMm);
  const r = settings.toolDiameterMm / 2;
  const rabbetCorners = [[15, 15], [105, 15], [105, 85], [15, 85]];
  let ledgeCells = 0;
  eachCell(sim, (x, y) => {
    const inOuter = inRect(x, y, [0, 0, 120, 100]);
    const top = inOuter && !inRect(x, y, [15, 15, 105, 85]);
    const ledge = inRect(x, y, [15, 15, 105, 85]) && !inRect(x, y, [20, 20, 100, 80]);
    if (top) assert.ok(sim.at(x, y) >= -1e-9, `frame face cut at ${x},${y}`);
    if (ledge) {
      assert.ok(sim.at(x, y) >= -6 - 1e-9, `rabbet floor gouged at ${x},${y}`);
      const nearWall = nearRectEdge(x, y, [15, 15, 105, 85], 0.3) || nearRectEdge(x, y, [20, 20, 100, 80], 0.3);
      const inCornerFillet = rabbetCorners.some(([cx, cy]) => Math.hypot(x - cx, y - cy) < r * 1.5);
      if (!nearWall && !inCornerFillet) {
        ledgeCells++;
        assert.ok(sim.at(x, y) <= -6 + 1e-6, `rabbet not cleared at ${x},${y}: ${sim.at(x, y)}`);
      }
    }
  });
  assert.ok(ledgeCells > 1000);
});

test('rabbet on the back is an undercut until the part is flipped', () => {
  assert.throws(() => generateGrblGcode(rabbetOnBack(), {}), (error) => error instanceof GcodeExportError && /Cut from the back/.test(error.message));
  const { gcode, summary } = generateGrblGcode(rabbetOnBack(), { flip: true });
  assertWellFormed(gcode);
  assert.ok(summary.operations.pocket.passes > 0);
  assert.match(gcode, /part flipped/);
});

test('a blind recess on the back is never mistaken for a through hole', () => {
  // Plate with a magnet recess cut 2 mm into its underside.
  const triangles = new Float32Array([
    ...prism([rect(0, 0, 40, 40)], 0, 8),
    ...prism([rect(15, 15, 25, 25, true)], 0, 2),
  ]);
  assert.throws(() => generateGrblGcode(triangles, {}), /Cut from the back/);
  const settings = { ...DEFAULT_GCODE_SETTINGS, flip: true };
  const { gcode, summary } = generateGrblGcode(triangles, settings);
  assert.deepEqual(Object.keys(summary.operations).sort(), ['outside profile', 'pocket']);
  assert.ok(Math.abs(summary.operations.pocket.deepestMm - 2) < 1e-6);
  const sim = simulate(gcode, settings.toolDiameterMm, { bounds: [-10, -10, 50, 50] });
  eachCell(sim, (x, y) => {
    if (inRect(x, y, [0, 0, 40, 40])) assert.ok(sim.at(x, y) >= -2 - 1e-9, `plate cut too deep at ${x},${y}`);
    if (inRect(x, y, [15.3, 15.3, 24.7, 24.7]) && Math.min(x - 15, 25 - x, y - 15, 25 - y) > 0.3) {
      const corner = [[15, 15], [25, 15], [25, 25], [15, 25]].some(([cx, cy]) => Math.hypot(x - cx, y - cy) < 2.5);
      if (!corner) assert.ok(sim.at(x, y) <= -2 + 1e-6, `recess not cleared at ${x},${y}`);
    }
  });
});

test('sloped walls are cut at their widest point with a warning', () => {
  const triangles = new Float32Array(frustum(rect(0, 0, 50, 30), rect(5, 5, 45, 25), 0, 10));
  const settings = { ...DEFAULT_GCODE_SETTINGS, tabsPerLoop: 0 };
  const { gcode, warnings } = generateGrblGcode(triangles, settings);
  assert.ok(warnings.some((warning) => /Sloped or curved/.test(warning)));
  const sim = simulate(gcode, settings.toolDiameterMm, { bounds: [-10, -10, 60, 40] });
  eachCell(sim, (x, y) => {
    if (inRect(x, y, [0, 0, 50, 30])) assert.ok(sim.at(x, y) >= -1e-9, `base cut at ${x},${y}`);
  });
});

test('a window narrower than the tool is refused', () => {
  const triangles = new Float32Array(prism([rect(0, 0, 40, 40), rect(18, 18, 22, 22, true)], 0, 6));
  assert.throws(() => generateGrblGcode(triangles, { toolDiameterMm: 6 }), /tool does not fit/);
});

test('climb milling reverses the cut direction and keeps the start point', () => {
  const conventional = planGcodeJob(throughFrame(), { direction: 'conventional' }).passes[0].path;
  const climb = planGcodeJob(throughFrame(), { direction: 'climb' }).passes[0].path;
  assert.deepEqual(climb[0], conventional[0]);
  assert.deepEqual(climb[1], conventional[conventional.length - 1]);
});

test('origin options move the program zero', () => {
  const centered = generateGrblGcode(throughFrame(), { origin: 'center' }).summary.toolTravelMm;
  assert.ok(Math.abs(centered.x[0] + centered.x[1]) < 1e-6);
  const corner = generateGrblGcode(throughFrame(), {}).summary.toolTravelMm;
  assert.ok(corner.x[0] < 0 && corner.x[0] > -2, 'outside profile sits one tool radius left of X0');
});

test('settings are validated before anything is planned', () => {
  assert.throws(() => generateGrblGcode(throughFrame(), { stepOverPercent: 80 }), /stepOverPercent/);
  assert.throws(() => generateGrblGcode(throughFrame(), { feedRateMmMin: 'fast' }), /feedRateMmMin/);
  assert.throws(() => generateGrblGcode(throughFrame(), { tabHeightMm: 12 }), /Tab height/);
  assert.throws(() => generateGrblGcode(new Float32Array(), {}), /No triangles/);
});
