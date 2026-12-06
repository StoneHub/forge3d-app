// Turns slicer G-code into line segments a viewer can draw: one segment per
// extruding move, grouped by layer, each tagged with its feature type.
// Pure and streaming: feed text chunks with push(), then call finish().
//
// Written against PrusaSlicer 2.9 output (";LAYER_CHANGE", ";Z:", ";TYPE:"),
// with absolute or relative extrusion. Arcs (G2/G3) are drawn as their chord.

export const FEATURE_TYPES = Object.freeze([
  'Unknown',
  'Custom',
  'Skirt/Brim',
  'Perimeter',
  'External perimeter',
  'Overhang perimeter',
  'Internal infill',
  'Solid infill',
  'Top solid infill',
  'Bridge infill',
  'Gap fill',
  'Ironing',
  'Support material',
  'Support material interface',
  'Wipe tower',
]);

const TYPE_INDEX = new Map(FEATURE_TYPES.map((name, index) => [name, index]));
const WORD = /([XYZEFIJ])\s*(-?(?:\d+\.?\d*|\.\d+))/gi;

export function createToolpathParser() {
  let positions = new Float32Array(6 * 4096);
  let types = new Uint8Array(4096);
  let count = 0;
  const layerEnds = [];
  const layerZ = [];
  const bounds = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };

  let pending = '';
  let x = 0, y = 0, z = 0, e = 0;
  let absolute = true;
  let absoluteE = true;
  let type = 0;
  let layerOpen = false;
  let markerSeen = false;

  const grow = () => {
    const nextPositions = new Float32Array(positions.length * 2);
    nextPositions.set(positions);
    positions = nextPositions;
    const nextTypes = new Uint8Array(types.length * 2);
    nextTypes.set(types);
    types = nextTypes;
  };

  const closeLayer = () => {
    if (!layerOpen) return;
    layerEnds.push(count);
    layerOpen = false;
  };

  const openLayer = (height) => {
    closeLayer();
    layerZ.push(height);
    layerOpen = true;
  };

  const addSegment = (x0, y0, z0, x1, y1, z1) => {
    if (!layerOpen) openLayer(z1);
    if (count === types.length) grow();
    positions.set([x0, y0, z0, x1, y1, z1], count * 6);
    types[count] = type;
    count += 1;
    for (const [px, py, pz] of [[x0, y0, z0], [x1, y1, z1]]) {
      if (px < bounds.min[0]) bounds.min[0] = px;
      if (py < bounds.min[1]) bounds.min[1] = py;
      if (pz < bounds.min[2]) bounds.min[2] = pz;
      if (px > bounds.max[0]) bounds.max[0] = px;
      if (py > bounds.max[1]) bounds.max[1] = py;
      if (pz > bounds.max[2]) bounds.max[2] = pz;
    }
  };

  const handleComment = (line) => {
    if (line === ';LAYER_CHANGE') {
      // The purge line drawn before the first marker stays in layer 1.
      if (markerSeen || !layerOpen) openLayer(z);
      markerSeen = true;
      return;
    }
    if (line.startsWith(';Z:')) {
      const height = Number.parseFloat(line.slice(3));
      if (Number.isFinite(height) && layerZ.length) layerZ[layerZ.length - 1] = height;
      return;
    }
    if (line.startsWith(';TYPE:')) {
      type = TYPE_INDEX.get(line.slice(6).trim()) ?? 0;
    }
  };

  const handleLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line) return;
    if (line[0] === ';') { handleComment(line); return; }
    const code = line.split(/[\s;]/, 1)[0].toUpperCase();
    if (code === 'G90') { absolute = true; return; }
    if (code === 'G91') { absolute = false; return; }
    if (code === 'M82') { absoluteE = true; return; }
    if (code === 'M83') { absoluteE = false; return; }
    const isMove = code === 'G0' || code === 'G1' || code === 'G2' || code === 'G3';
    if (!isMove && code !== 'G92' && code !== 'G28') return;

    const commentAt = line.indexOf(';');
    const body = (commentAt === -1 ? line : line.slice(0, commentAt)).slice(code.length);
    const words = {};
    WORD.lastIndex = 0;
    for (let match = WORD.exec(body); match; match = WORD.exec(body)) {
      words[match[1].toUpperCase()] = Number.parseFloat(match[2]);
    }

    if (code === 'G92') {
      if (words.X !== undefined) x = words.X;
      if (words.Y !== undefined) y = words.Y;
      if (words.Z !== undefined) z = words.Z;
      if (words.E !== undefined) e = words.E;
      return;
    }
    if (code === 'G28') {
      const all = !/[XYZ]/i.test(body);
      if (all || /X/i.test(body)) x = 0;
      if (all || /Y/i.test(body)) y = 0;
      if (all || /Z/i.test(body)) z = 0;
      return;
    }

    const nextX = words.X === undefined ? x : absolute ? words.X : x + words.X;
    const nextY = words.Y === undefined ? y : absolute ? words.Y : y + words.Y;
    const nextZ = words.Z === undefined ? z : absolute ? words.Z : z + words.Z;
    let extruded = 0;
    if (words.E !== undefined) {
      // Extrusion follows G91 as well as M83, as Marlin does.
      const relativeE = !absoluteE || !absolute;
      extruded = relativeE ? words.E : words.E - e;
      e = relativeE ? e + words.E : words.E;
    }
    const moved = nextX !== x || nextY !== y;
    if (extruded > 0 && moved) addSegment(x, y, z, nextX, nextY, nextZ);
    x = nextX; y = nextY; z = nextZ;
  };

  return {
    push(chunk) {
      pending += chunk;
      let start = 0;
      for (let end = pending.indexOf('\n', start); end !== -1; end = pending.indexOf('\n', start)) {
        handleLine(pending.slice(start, end));
        start = end + 1;
      }
      pending = pending.slice(start);
    },
    finish() {
      if (pending) handleLine(pending);
      pending = '';
      closeLayer();
      return {
        segmentCount: count,
        positions: positions.slice(0, count * 6),
        types: types.slice(0, count),
        layerEnds: Uint32Array.from(layerEnds),
        layerZ: Float32Array.from(layerZ),
        typeNames: [...FEATURE_TYPES],
        bounds: count ? { min: [...bounds.min], max: [...bounds.max] } : null,
      };
    },
  };
}

export function parseGcodeToolpath(text) {
  const parser = createToolpathParser();
  parser.push(String(text || ''));
  return parser.finish();
}
