// 2D geometry for Forge3D's 2.5D CAM: mesh sections, polygon offsets and
// clearance checks. Pure JavaScript with no Three.js dependency so it can run
// in the renderer, in Node tests, or in a worker.
//
// Conventions used throughout:
// - A loop is an array of [x, y] points, implicitly closed.
// - Every loop is oriented with material on its LEFT. Outer boundaries run
//   counter-clockwise (positive area); holes run clockwise (negative area).
// - "Offsetting by d" moves a loop d millimetres to its RIGHT, away from the
//   material. That is the tool-centre path for a cutter of radius d.

const KEY_SCALE = 1e5;

export function signedArea(loop) {
  let area = 0;
  for (let i = 0; i < loop.length; i++) {
    const [x1, y1] = loop[i];
    const [x2, y2] = loop[(i + 1) % loop.length];
    area += x1 * y2 - x2 * y1;
  }
  return area / 2;
}

export function loopBounds(loop) {
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const [x, y] of loop) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

export function loopLength(loop) {
  let length = 0;
  for (let i = 0; i < loop.length; i++) {
    const [x1, y1] = loop[i];
    const [x2, y2] = loop[(i + 1) % loop.length];
    length += Math.hypot(x2 - x1, y2 - y1);
  }
  return length;
}

/** Ray-casting test; orientation does not matter. Boundary points are unspecified. */
export function pointInPolygon([px, py], loop) {
  let inside = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const [xi, yi] = loop[i];
    const [xj, yj] = loop[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** True when the point lies inside material described by a set of loops (even-odd). */
export function pointInRegion(point, loops) {
  let inside = false;
  for (const loop of loops) if (pointInPolygon(point, loop.points || loop)) inside = !inside;
  return inside;
}

function pointSegmentDistance([px, py], [ax, ay], [bx, by]) {
  const dx = bx - ax; const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  let t = lengthSq ? ((px - ax) * dx + (py - ay) * dy) / lengthSq : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function orient(a, b, c) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function segmentsCross(a, b, c, d) {
  const o1 = orient(a, b, c); const o2 = orient(a, b, d);
  const o3 = orient(c, d, a); const o4 = orient(c, d, b);
  return ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0));
}

export function segmentDistance(a, b, c, d) {
  if (segmentsCross(a, b, c, d)) return 0;
  return Math.min(
    pointSegmentDistance(a, c, d), pointSegmentDistance(b, c, d),
    pointSegmentDistance(c, a, b), pointSegmentDistance(d, a, b),
  );
}

/** Minimum distance between an open or closed path and the edges of a set of loops. */
export function pathClearance(path, loops, { closed = true } = {}) {
  let best = Infinity;
  const count = closed ? path.length : path.length - 1;
  for (let i = 0; i < count; i++) {
    const a = path[i]; const b = path[(i + 1) % path.length];
    for (const loop of loops) {
      const points = loop.points || loop;
      for (let j = 0; j < points.length; j++) {
        const distance = segmentDistance(a, b, points[j], points[(j + 1) % points.length]);
        if (distance < best) best = distance;
      }
    }
  }
  return best;
}

export function loopsCross(a, b) {
  for (let i = 0; i < a.length; i++) {
    const p = a[i]; const q = a[(i + 1) % a.length];
    for (let j = 0; j < b.length; j++) {
      if (segmentsCross(p, q, b[j], b[(j + 1) % b.length])) return true;
    }
  }
  return false;
}

export function loopSelfIntersects(loop) {
  const n = loop.length;
  for (let i = 0; i < n; i++) {
    const a = loop[i]; const b = loop[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (segmentsCross(a, b, loop[j], loop[(j + 1) % n])) return true;
    }
  }
  return false;
}

/** Drops repeated points and points that lie on a straight line between their neighbours. */
export function simplifyLoop(loop, tolerance = 1e-6) {
  let points = loop.slice();
  let changed = true;
  while (changed && points.length >= 3) {
    changed = false;
    const next = [];
    for (let i = 0; i < points.length; i++) {
      const prev = next.length ? next[next.length - 1] : points[points.length - 1];
      const cur = points[i];
      const after = points[(i + 1) % points.length];
      const span = Math.hypot(after[0] - prev[0], after[1] - prev[1]);
      const repeated = Math.hypot(cur[0] - prev[0], cur[1] - prev[1]) <= tolerance;
      const straight = span > tolerance && Math.abs(orient(prev, cur, after)) / span <= tolerance
        && (cur[0] - prev[0]) * (after[0] - cur[0]) + (cur[1] - prev[1]) * (after[1] - cur[1]) > 0;
      if (repeated || straight) changed = true;
      else next.push(cur);
    }
    points = next;
  }
  return points;
}

const vertexKey = (x, y, z) => `${Math.round(x * KEY_SCALE)},${Math.round(y * KEY_SCALE)},${Math.round(z * KEY_SCALE)}`;
const pointKey = ([x, y]) => `${Math.round(x * KEY_SCALE)},${Math.round(y * KEY_SCALE)}`;

/**
 * Cuts a triangle soup with the plane z = height. The plane must not pass
 * through a vertex; callers pick heights strictly between vertex levels.
 * @param {Float32Array|number[]} vertices 9 numbers per triangle
 * @returns {{ loops: {points: number[][], hole: boolean, area: number}[], openChains: number }}
 */
export function sectionMesh(vertices, height) {
  const crossings = new Map();
  const segments = [];
  const edgePoint = (a, b) => {
    const ka = vertexKey(...a); const kb = vertexKey(...b);
    const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
    let point = crossings.get(key);
    if (!point) {
      const [lo, hi] = ka < kb ? [a, b] : [b, a];
      const t = (height - lo[2]) / (hi[2] - lo[2]);
      point = [lo[0] + t * (hi[0] - lo[0]), lo[1] + t * (hi[1] - lo[1])];
      crossings.set(key, point);
    }
    return point;
  };

  for (let i = 0; i + 8 < vertices.length; i += 9) {
    const tri = [
      [vertices[i], vertices[i + 1], vertices[i + 2]],
      [vertices[i + 3], vertices[i + 4], vertices[i + 5]],
      [vertices[i + 6], vertices[i + 7], vertices[i + 8]],
    ];
    const above = tri.map((v) => v[2] > height);
    const count = above.filter(Boolean).length;
    if (count === 0 || count === 3) continue;
    const points = [];
    for (let e = 0; e < 3; e++) {
      const a = tri[e]; const b = tri[(e + 1) % 3];
      if (above[e] !== above[(e + 1) % 3]) points.push(edgePoint(a, b));
    }
    if (points.length !== 2) continue;
    let [p, q] = points;
    if (pointKey(p) === pointKey(q)) continue;
    // Orient so the triangle's outward normal points to the segment's right,
    // which leaves the solid on the left.
    const ux = tri[1][0] - tri[0][0]; const uy = tri[1][1] - tri[0][1]; const uz = tri[1][2] - tri[0][2];
    const vx = tri[2][0] - tri[0][0]; const vy = tri[2][1] - tri[0][1]; const vz = tri[2][2] - tri[0][2];
    const nx = uy * vz - uz * vy; const ny = uz * vx - ux * vz;
    const dx = q[0] - p[0]; const dy = q[1] - p[1];
    if (dy * nx - dx * ny < 0) [p, q] = [q, p];
    segments.push([p, q]);
  }

  const byStart = new Map();
  for (const segment of segments) {
    const key = pointKey(segment[0]);
    if (!byStart.has(key)) byStart.set(key, []);
    byStart.get(key).push(segment);
  }

  const used = new Set();
  const rawLoops = [];
  let openChains = 0;
  for (const segment of segments) {
    if (used.has(segment)) continue;
    const chain = [segment[0]];
    let current = segment;
    let closed = false;
    while (current && !used.has(current)) {
      used.add(current);
      const endKey = pointKey(current[1]);
      if (endKey === pointKey(chain[0])) { closed = true; break; }
      chain.push(current[1]);
      current = (byStart.get(endKey) || []).find((candidate) => !used.has(candidate));
    }
    if (closed && chain.length >= 3) rawLoops.push(chain);
    else openChains++;
  }

  const loops = rawLoops.map((points) => simplifyLoop(points)).filter((points) => points.length >= 3 && Math.abs(signedArea(points)) > 1e-8);
  // Classify by nesting parity rather than trusting mesh normals.
  const classified = loops.map((points, index) => {
    const probe = points[0];
    let depth = 0;
    loops.forEach((other, otherIndex) => { if (otherIndex !== index && pointInPolygon(probe, other)) depth++; });
    const hole = depth % 2 === 1;
    let oriented = points;
    const area = signedArea(points);
    if ((hole && area > 0) || (!hole && area < 0)) oriented = points.slice().reverse();
    return { points: oriented, hole, area: signedArea(oriented) };
  });
  return { loops: classified, openChains };
}

/** Net material area of a section (outer areas minus hole areas). */
export function sectionArea(section) {
  return section.loops.reduce((sum, loop) => sum + loop.area, 0);
}

function arcPoints(center, from, to, sweep, radius, tolerance) {
  const ratio = Math.min(1, tolerance / Math.max(radius, 1e-9));
  const maxStep = ratio >= 1 ? Math.PI / 2 : Math.max(2 * Math.acos(1 - ratio), Math.PI / 180);
  const steps = Math.max(1, Math.ceil(sweep / maxStep));
  const step = sweep / steps;
  const start = Math.atan2(from[1], from[0]);
  // Circumscribed polygon: every segment is tangent to the true arc, so the
  // path never comes closer than `radius` to the corner it rounds.
  const outer = radius / Math.cos(step / 2);
  const points = [];
  for (let s = 1; s <= steps; s++) {
    const angle = start + (s - 0.5) * step;
    points.push([center[0] + outer * Math.cos(angle), center[1] + outer * Math.sin(angle)]);
  }
  return points;
}

/**
 * Offsets a loop `distance` mm to its right (away from material). Convex
 * material corners get round joins, concave corners get sharp joins, and edges
 * that shrink to nothing are removed.
 * @returns {{ points: number[][] } | { collapsed: true } | { invalid: string }}
 */
export function offsetLoop(loop, distance, { arcTolerance = 0.01 } = {}) {
  const source = simplifyLoop(loop);
  const n = source.length;
  if (n < 3) return { collapsed: true };
  const originalSign = Math.sign(signedArea(source));
  let edges = source.map((p, index) => {
    const q = source[(index + 1) % n];
    const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const u = [(q[0] - p[0]) / length, (q[1] - p[1]) / length];
    return { p, q, u, normal: [u[1], -u[0]], index };
  });

  let joins;
  for (let pass = 0; pass <= n + 2; pass++) {
    if (edges.length < 3) return { collapsed: true };
    joins = [];
    for (let i = 0; i < edges.length; i++) {
      const prev = edges[(i - 1 + edges.length) % edges.length];
      const cur = edges[i];
      const turn = prev.u[0] * cur.u[1] - prev.u[1] * cur.u[0];
      const dot = prev.u[0] * cur.u[0] + prev.u[1] * cur.u[1];
      const adjacent = (prev.index + 1) % n === cur.index;
      const prevEnd = [prev.q[0] + distance * prev.normal[0], prev.q[1] + distance * prev.normal[1]];
      const curStart = [cur.p[0] + distance * cur.normal[0], cur.p[1] + distance * cur.normal[1]];
      if (Math.abs(turn) < 1e-12) {
        if (dot < 0) return { collapsed: true };
        if (!adjacent) return { invalid: 'parallel edges met after a collapse' };
        joins.push({ end: curStart, start: curStart, arc: [] });
      } else if (turn > 0 && adjacent) {
        const sweep = Math.atan2(turn, dot);
        joins.push({ end: prevEnd, start: curStart, arc: arcPoints(cur.p, prev.normal, cur.normal, sweep, distance, arcTolerance) });
      } else if (turn > 0) {
        return { invalid: 'offset reached a narrow feature' };
      } else {
        // Intersection of the two offset lines.
        const ax = prevEnd[0]; const ay = prevEnd[1];
        const bx = curStart[0]; const by = curStart[1];
        const t = ((bx - ax) * cur.u[1] - (by - ay) * cur.u[0]) / turn;
        const point = [ax + t * prev.u[0], ay + t * prev.u[1]];
        joins.push({ end: point, start: point, arc: [] });
      }
    }
    const reversed = new Set();
    edges.forEach((edge, i) => {
      const start = joins[i].start;
      const end = joins[(i + 1) % edges.length].end;
      if ((end[0] - start[0]) * edge.u[0] + (end[1] - start[1]) * edge.u[1] < -1e-9) reversed.add(edge);
    });
    if (!reversed.size) break;
    edges = edges.filter((edge) => !reversed.has(edge));
    if (pass === n + 2) return { invalid: 'offset did not settle' };
  }

  const points = [];
  edges.forEach((_, i) => {
    const join = joins[i];
    points.push(join.end, ...join.arc, join.start);
  });
  const cleaned = simplifyLoop(points, 1e-7);
  if (cleaned.length < 3) return { collapsed: true };
  const area = signedArea(cleaned);
  if (Math.sign(area) !== originalSign || Math.abs(area) < 1e-6) return { collapsed: true };
  if (loopSelfIntersects(cleaned)) return { invalid: 'offset path crosses itself' };
  return { points: cleaned };
}

/** True when every vertex of `loop` is inside one of `containers` and it crosses none of `boundaries`. */
export function loopInsideAny(loop, containers, boundaries = containers) {
  if (!containers.length) return false;
  for (const point of loop) {
    if (!containers.some((container) => pointInPolygon(point, container))) return false;
  }
  return !boundaries.some((boundary) => loopsCross(loop, boundary));
}
