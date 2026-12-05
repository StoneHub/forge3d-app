import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  buildPrusaSlicerCandidates,
  parsePrusaSlicerVersion,
  resolvePrusaSlicerBin,
  resolvePrusaSlicerLaunch,
} from '../electron/slicer-bin.mjs';
import {
  buildPrusaConfig,
  buildSliceArgs,
  parseDuration,
  parseProgressLine,
  parseSliceStats,
  parseWarnings,
  prusaSlicerAdapter,
  slice,
} from '../electron/slicer-prusa.mjs';
import { createToolpathParser, parseGcodeToolpath } from '../electron/gcode-toolpath.mjs';
import { normalizePrintProfile } from '../src/forge3d/print-profile.js';

// ── Finding the installed slicer ─────────────────────────────────────────────
test('FORGE3D_PRUSASLICER_BIN wins over platform defaults', () => {
  const result = resolvePrusaSlicerBin({
    env: { FORGE3D_PRUSASLICER_BIN: '/custom/prusa-slicer' },
    platform: 'darwin',
    existsSync: (candidate) => candidate === '/custom/prusa-slicer',
  });
  assert.equal(result.path, '/custom/prusa-slicer');
  assert.equal(result.source, 'FORGE3D_PRUSASLICER_BIN');
});

test('checks the macOS app bundle, then PATH', () => {
  const candidates = buildPrusaSlicerCandidates({ env: { PATH: '/opt/homebrew/bin', HOME: '/Users/me' }, platform: 'darwin' });
  assert.equal(candidates[0].path, '/Applications/PrusaSlicer.app/Contents/MacOS/PrusaSlicer');
  assert.ok(candidates.some((candidate) => candidate.path === '/Users/me/Applications/PrusaSlicer.app/Contents/MacOS/PrusaSlicer'));
  assert.deepEqual(candidates.slice(-2), [
    { path: '/opt/homebrew/bin/prusa-slicer', source: 'PATH' },
    { path: '/opt/homebrew/bin/PrusaSlicer', source: 'PATH' },
  ]);
});

test('prefers the console build on Windows', () => {
  const candidates = buildPrusaSlicerCandidates({ env: { PATH: 'D:\\Tools' }, platform: 'win32' });
  assert.equal(candidates[0].path, 'C:\\Program Files\\Prusa3D\\PrusaSlicer\\prusa-slicer-console.exe');
  assert.equal(candidates.at(-2).path, 'D:\\Tools\\prusa-slicer-console.exe');
});

test('says where to get PrusaSlicer when it is missing', () => {
  const result = resolvePrusaSlicerBin({ env: {}, platform: 'linux', existsSync: () => false });
  assert.equal(result.path, null);
  assert.match(result.message, /PrusaSlicer not found/);
  assert.match(result.message, /prusa3d\.com/);
  assert.match(result.message, /FORGE3D_PRUSASLICER_BIN/);
});

test('reads the version from --help and reports a launch that fails', () => {
  assert.equal(parsePrusaSlicerVersion('PrusaSlicer-2.9.7 based on Slic3r (with GUI support)\n'), '2.9.7');
  assert.equal(parsePrusaSlicerVersion('something else'), null);

  const options = { env: { FORGE3D_PRUSASLICER_BIN: '/custom/ps' }, platform: 'darwin', existsSync: () => true };
  const ok = resolvePrusaSlicerLaunch({ ...options, spawnSync: () => ({ status: 0, stdout: 'PrusaSlicer-2.9.7 based on Slic3r\n' }) });
  assert.equal(ok.command, '/custom/ps');
  assert.equal(ok.version, '2.9.7');

  const blocked = resolvePrusaSlicerLaunch({ ...options, spawnSync: () => ({ status: null, error: new Error('spawnSync ETIMEDOUT') }) });
  assert.equal(blocked.command, null);
  assert.match(blocked.message, /did not answer --help/);
  assert.match(blocked.message, /first-launch prompt/);
});

// ── Config and command line ──────────────────────────────────────────────────
test('writes a config for the Geeetech M1 with a corner-origin 105 mm bed', () => {
  const { text, bedCenter, bed } = buildPrusaConfig(normalizePrintProfile({ printerId: 'geeetech-m1' }));
  assert.deepEqual(bedCenter, [52.5, 52.5]);
  assert.deepEqual(bed, { widthMm: 105, depthMm: 105, heightMm: 95 });
  assert.match(text, /^bed_shape = 0x0,105x0,105x105,0x105$/m);
  assert.match(text, /^max_print_height = 95$/m);
  assert.match(text, /^binary_gcode = 0$/m);
  assert.match(text, /^temperature = 210$/m);
  assert.match(text, /^first_layer_temperature = 215$/m);
  assert.match(text, /^brim_width = 2$/m);
  assert.match(text, /^skirts = 0$/m);
  assert.match(text, /^infill_speed = 120$/m);
  assert.match(text, /^perimeter_speed = 80$/m);
  assert.match(text, /^external_perimeter_speed = 50$/m);
  // G-code blocks stay on one config line, with the slicer's own placeholders.
  const start = text.split('\n').find((line) => line.startsWith('start_gcode = '));
  assert.match(start, /M104 S\{first_layer_temperature\[0\]\}/);
  assert.match(start, /\\nG28 ; home all axes\\n/);
});

test('clamps values from the renderer and keeps injected lines out of the config', () => {
  const { text } = buildPrusaConfig({
    printer: { name: 'Evil\nbed_shape = 0x0', bedWidthMm: 'wide', bedDepthMm: 1e9, nozzleMm: 0.4, startGcode: 'G28\nM104 S200', endGcode: 'M84' },
    settings: { layerHeightMm: 5, infillPercent: 400, nozzleTempC: 999, adhesion: 'glue', supports: 1, filamentType: 'PLA\nfoo = 1' },
  });
  const lines = text.split('\n');
  assert.equal(lines.filter((line) => line.startsWith('bed_shape')).length, 1);
  assert.match(text, /^bed_shape = 0x0,220x0,220x10000,0x10000$/m);
  assert.match(text, /^layer_height = 0\.4$/m);
  assert.match(text, /^fill_density = 100%$/m);
  assert.match(text, /^temperature = 300$/m);
  assert.match(text, /^skirts = 1$/m);
  assert.match(text, /^support_material = 1$/m);
  assert.match(text, /^filament_type = PLA foo = 1$/m);
  assert.match(text, /^start_gcode = G28\\nM104 S200$/m);
});

test('builds the command line that worked in the spike', () => {
  assert.deepEqual(
    buildSliceArgs({ configPath: '/t/p.ini', stlPath: '/t/cube.stl', outputPath: '/t/out.gcode', bedCenter: [52.5, 52.5] }),
    ['--export-gcode', '--load', '/t/p.ini', '--center', '52.5,52.5', '--output', '/t/out.gcode', '/t/cube.stl'],
  );
});

// ── Reading what the slicer said ─────────────────────────────────────────────
const TAIL = `G1 X5 Y5 F3000 ;Move away
; filament used [mm] = 1372.54
; filament used [cm3] = 3.30
; filament used [g] = 4.09
; total filament used [g] = 4.09
; total filament cost = 0.00
; estimated printing time (normal mode) = 18m 46s
; estimated printing time (silent mode) = 18m 45s
; estimated first layer printing time (normal mode) = 1m 16s

; prusaslicer_config = begin
; binary_gcode = 0
`;

test('parses time and filament from the trailing comments', () => {
  assert.deepEqual(parseSliceStats(TAIL), {
    filamentMm: 1372.54,
    filamentCm3: 3.3,
    filamentGrams: 4.09,
    printTime: '18m 46s',
    printTimeSeconds: 1126,
    firstLayerTime: '1m 16s',
  });
  assert.equal(parseSliceStats('').printTime, null);
  assert.equal(parseDuration('1d 2h 3m 4s'), 93784);
  assert.equal(parseDuration('50m 24s'), 3024);
  assert.equal(parseDuration('soon'), null);
});

test('parses progress lines and warning blocks', () => {
  assert.deepEqual(parseProgressLine('20 => Generating perimeters'), { percent: 20, label: 'Generating perimeters' });
  assert.equal(parseProgressLine('Slicing result exported to cube.gcode'), null);
  const warnings = parseWarnings(`print warning: Detected print stability issues:

floaty.stl
Floating object part, Loose extrusions

Consider enabling supports.
print warning: Empty layer between 2 and 10.2.

Object name: floaty.stl
`);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /^Detected print stability issues: floaty\.stl Floating object part, Loose extrusions Consider enabling supports\.$/);
  assert.match(warnings[1], /^Empty layer between 2 and 10\.2\./);
  assert.deepEqual(parseWarnings(''), []);
});

// ── Toolpath parser ──────────────────────────────────────────────────────────
// Lines taken from a PrusaSlicer 2.9.7 slice of a 20 mm cube, shortened.
const FIXTURE = `; generated by PrusaSlicer 2.9.7
;TYPE:Custom
G28 ; Home all axes
G1 Z0.28 ;Move Z Axis up
G92 E0 ;Reset Extruder
G1 Y3 F2400 ;Move to start position
G1 X75 E40 F500 ;Draw a filament line
G92 E0 ;Reset Extruder
G90 ; use absolute coordinates
M82 ; use absolute distances for extrusion
;LAYER_CHANGE
;Z:0.2
;HEIGHT:0.2
G1 E-2 F2400
G92 E0
G1 Z.2 F12000
G1 X41.163 Y41.565
G1 E2 F2400
;TYPE:Skirt/Brim
;WIDTH:0.4
G1 F1500
G1 X41.665 Y41.092 E2.02048
G1 X42.229 Y40.893 E2.03824
;LAYER_CHANGE
;Z:0.4
;HEIGHT:0.2
G1 E.03824 F2400
G92 E0
G1 Z.4 F12000
G1 X61.943 Y61.943
G1 E2 F2400
;TYPE:Perimeter
G1 X43.057 Y61.943 E2.56075
;TYPE:External perimeter
G1 X43.057 Y43.057 E3.1215
G1 X61.943 Y43.057 E3.1215 ; no extrusion: a travel
; filament used [mm] = 3.12
`;

test('turns G-code into per-layer segments tagged with feature types', () => {
  const toolpath = parseGcodeToolpath(FIXTURE);
  const name = (segment) => toolpath.typeNames[toolpath.types[segment]];
  assert.equal(toolpath.segmentCount, 5);
  // The purge line drawn before the first marker belongs to layer 1.
  assert.deepEqual([...toolpath.layerEnds], [3, 5]);
  assert.deepEqual([...toolpath.layerZ].map((z) => Number(z.toFixed(2))), [0.2, 0.4]);
  assert.deepEqual([0, 1, 2, 3, 4].map(name), ['Custom', 'Skirt/Brim', 'Skirt/Brim', 'Perimeter', 'External perimeter']);
  // Purge line: from the homed origin moved to Y3, then to X75, at Z0.28.
  assert.deepEqual([...toolpath.positions.slice(0, 6)].map((v) => Number(v.toFixed(3))), [0, 3, 0.28, 75, 3, 0.28]);
  // "Z.2" (no leading zero) is read as 0.2.
  assert.equal(Number(toolpath.positions[8].toFixed(2)), 0.2);
  assert.deepEqual(toolpath.bounds.min.map((v) => Number(v.toFixed(2))), [0, 3, 0.2]);
  assert.deepEqual(toolpath.bounds.max.map((v) => Number(v.toFixed(3))), [75, 61.943, 0.4]);
  assert.ok(toolpath.positions instanceof Float32Array);
  assert.ok(toolpath.types instanceof Uint8Array);
});

test('gives the same result when the text arrives in arbitrary chunks', () => {
  const whole = parseGcodeToolpath(FIXTURE);
  const parser = createToolpathParser();
  for (let index = 0; index < FIXTURE.length; index += 7) parser.push(FIXTURE.slice(index, index + 7));
  const chunked = parser.finish();
  assert.deepEqual([...chunked.positions], [...whole.positions]);
  assert.deepEqual([...chunked.layerEnds], [...whole.layerEnds]);
  assert.deepEqual([...chunked.types], [...whole.types]);
});

test('handles relative extrusion and files with no layer markers', () => {
  const toolpath = parseGcodeToolpath('G90\nM83\nG1 X10 Y0 E1\nG1 X10 Y10 E-1\nG1 X0 Y10 E0.5\n');
  assert.equal(toolpath.segmentCount, 2);
  assert.deepEqual([...toolpath.layerEnds], [2]);
  assert.equal(parseGcodeToolpath('').segmentCount, 0);
  assert.equal(parseGcodeToolpath('').bounds, null);
});

test('grows past its first buffer without losing segments', () => {
  const lines = ['G90', 'M83'];
  for (let index = 1; index <= 5000; index += 1) lines.push(`G1 X${index} Y${index % 2} E0.1`);
  const toolpath = parseGcodeToolpath(lines.join('\n'));
  assert.equal(toolpath.segmentCount, 5000);
  assert.equal(toolpath.positions[4999 * 6 + 3], 5000);
});

// ── The adapter, without a slicer ────────────────────────────────────────────
test('the adapter has the shape another engine would also provide', () => {
  assert.equal(prusaSlicerAdapter.id, 'prusaslicer');
  for (const key of ['detect', 'slice', 'openInApp']) assert.equal(typeof prusaSlicerAdapter[key], 'function');
});

test('reports a part that does not fit even though the slicer exits with 0', async () => {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'forge3d-slice-test-'));
  const fakeSpawn = () => {
    const listeners = {};
    const stream = (name) => ({ on: (event, handler) => { listeners[`${name}:${event}`] = handler; } });
    const child = { stdout: stream('stdout'), stderr: stream('stderr'), kill() {}, on: (event, handler) => { listeners[event] = handler; } };
    setImmediate(() => {
      listeners['stdout:data'](Buffer.from('10 => Processing triangulated mesh\nAll objects are outside of the print volume.\n'));
      listeners.close(0);
    });
    return child;
  };
  const progress = [];
  await assert.rejects(
    slice({ launch: { command: '/fake/ps' }, profile: normalizePrintProfile(), stlPath: '/t/big.stl', workDir, spawn: fakeSpawn, onProgress: (entry) => progress.push(entry.percent) }),
    /does not fit on this printer's bed/,
  );
  assert.deepEqual(progress, [10]);
  await assert.rejects(slice({ launch: { command: null, message: 'PrusaSlicer not found.' }, workDir }), /PrusaSlicer not found/);
  await fs.rm(workDir, { recursive: true, force: true });
});

// ── Integration: needs PrusaSlicer installed, so CI skips it ────────────────
function cubeStl(size) {
  const s = size;
  const quads = [
    [[0, 0, 0], [0, s, 0], [s, s, 0], [s, 0, 0]], [[0, 0, s], [s, 0, s], [s, s, s], [0, s, s]],
    [[0, 0, 0], [s, 0, 0], [s, 0, s], [0, 0, s]], [[0, s, 0], [0, s, s], [s, s, s], [s, s, 0]],
    [[0, 0, 0], [0, 0, s], [0, s, s], [0, s, 0]], [[s, 0, 0], [s, s, 0], [s, s, s], [s, 0, s]],
  ];
  const facet = (a, b, c) => `facet normal 0 0 0\n outer loop\n${[a, b, c].map((v) => `  vertex ${v.join(' ')}`).join('\n')}\n endloop\nendfacet`;
  return `solid cube\n${quads.flatMap(([a, b, c, d]) => [facet(a, b, c), facet(a, c, d)]).join('\n')}\nendsolid cube\n`;
}

const installed = resolvePrusaSlicerLaunch();
test('slices a 20 mm cube with the installed PrusaSlicer', { skip: installed.command ? false : 'PrusaSlicer is not installed' }, async () => {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'forge3d-slice-test-'));
  try {
    const stlPath = path.join(workDir, 'cube20.stl');
    await fs.writeFile(stlPath, cubeStl(20));
    const progress = [];
    const result = await slice({ launch: installed, profile: normalizePrintProfile({ printerId: 'geeetech-m1' }), stlPath, workDir, onProgress: (entry) => progress.push(entry) });

    assert.equal(result.stats.layerCount, 100);
    assert.ok(result.stats.printTimeSeconds > 300, `print time ${result.stats.printTime}`);
    assert.ok(result.stats.filamentMm > 500 && result.stats.filamentMm < 5000, `filament ${result.stats.filamentMm}`);
    assert.ok(result.stats.filamentGrams > 1);
    assert.ok(progress.length > 3);
    assert.deepEqual(result.warnings, []);

    // Corner origin: a 20 mm cube centred on a 105 mm bed spans 42.5 to 62.5.
    const { toolpath } = result;
    const names = new Set([...toolpath.types].map((index) => toolpath.typeNames[index]));
    for (const expected of ['External perimeter', 'Internal infill', 'Top solid infill', 'Skirt/Brim']) assert.ok(names.has(expected), expected);
    let minX = Infinity; let maxX = -Infinity;
    toolpath.types.forEach((type, segment) => {
      if (toolpath.typeNames[type] !== 'External perimeter') return;
      for (const offset of [0, 3]) {
        minX = Math.min(minX, toolpath.positions[segment * 6 + offset]);
        maxX = Math.max(maxX, toolpath.positions[segment * 6 + offset]);
      }
    });
    assert.ok(Math.abs(minX - 42.7) < 0.2 && Math.abs(maxX - 62.3) < 0.2, `outer wall spans ${minX} to ${maxX}`);
    assert.equal(Number(toolpath.layerZ.at(-1).toFixed(1)), 20);
    assert.equal(toolpath.layerEnds.at(-1), toolpath.segmentCount);

    const gcode = await fs.readFile(result.gcodePath, 'utf8');
    assert.match(gcode, /^; generated by PrusaSlicer/);
    assert.match(gcode, /^M109 S215 ; wait for hotend temperature$/m);
  } finally {
    await fs.rm(workDir, { recursive: true, force: true });
  }
});
