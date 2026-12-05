import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as THREE from 'three';
import {
  buildAssemblyProject, openAssemblyProject, partSourceToProject, projectSourceToPart,
  scadTransformToViewport, viewportTransformToScad,
} from '../src/forge3d/assembly-project.js';
import {
  createAssemblyGeometryFromDesignGeometry, createAssemblyPart, deserializeAssemblyScene,
  getAssemblyPartWorldBox, serializeAssemblyScene,
} from '../src/forge3d/assembly.js';
import { buildAssemblyTransformMatrix } from '../src/forge3d/assembly-transform.js';
import {
  CACHE_DIR_NAME, openAssemblyProjectFile, saveAssemblyProjectFile, toProjectPath, viewportPositionsToStl,
} from '../electron/assembly-project-io.mjs';

const close = (actual, expected, message, tolerance = 1e-4) => {
  assert.equal(actual.length, expected.length, message);
  actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < tolerance, `${message}: [${index}] ${value} vs ${expected[index]}`));
};

async function tempDir(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'forge3d-project-test-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

// OpenSCAD's own meaning, written out without Three.js Euler orders:
// translate(p) rotate([x,y,z]) scale(s) = T · Rz · Ry · Rx · S.
function openScadMatrix({ position, rotation, scale }) {
  const [rx, ry, rz] = rotation.map(THREE.MathUtils.degToRad);
  return new THREE.Matrix4().makeTranslation(...position)
    .multiply(new THREE.Matrix4().makeRotationZ(rz))
    .multiply(new THREE.Matrix4().makeRotationY(ry))
    .multiply(new THREE.Matrix4().makeRotationX(rx))
    .multiply(new THREE.Matrix4().makeScale(...scale));
}

const scadToViewport = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
const samples = [
  { position: [10, 5, -3], rotation: [0, 0, 0], scale: [1, 1, 1] },
  { position: [0, 0, 0], rotation: [0, 90, 0], scale: [1, 1, 1] },
  { position: [12.5, -4, 7], rotation: [31, 42, 53], scale: [2, 3, 4] },
  { position: [-8, 2, 0.5], rotation: [-120, 15, 170], scale: [1, 0.5, 2] },
];

test('a viewport placement means the same OpenSCAD placement after conversion', () => {
  for (const viewport of samples) {
    const scad = viewportTransformToScad(viewport);
    // World position of an OpenSCAD-space point, both ways, compared in OpenSCAD space.
    const viaViewport = scadToViewport.clone().invert()
      .multiply(buildAssemblyTransformMatrix(viewport)).multiply(scadToViewport);
    close(viaViewport.toArray(), openScadMatrix(scad).toArray(), JSON.stringify(viewport));
  }
});

test('known values: Y-up position and vertical spin map to Z-up position and rotate([0,0,a])', () => {
  assert.deepEqual(viewportTransformToScad({ position: [10, 5, -3] }).position, [10, 3, 5]);
  assert.deepEqual(viewportTransformToScad({ rotation: [0, 90, 0] }).rotation, [0, 0, 90]);
  assert.deepEqual(viewportTransformToScad({ scale: [2, 3, 4] }).scale, [2, 4, 3]);
});

test('placements survive a round trip through the file frame', () => {
  for (const viewport of samples) {
    const back = scadTransformToViewport(viewportTransformToScad(viewport));
    close(buildAssemblyTransformMatrix(back).toArray(), buildAssemblyTransformMatrix(viewport).toArray(), JSON.stringify(viewport));
  }
});

test('every source kind maps to the file and back; unrecorded inputs are frozen', () => {
  const cases = [
    [{ kind: 'active-render', filePath: '/m/a.scad' }, {}, { kind: 'scad', path: '/m/a.scad', origin: 'design' }],
    [{ kind: 'active-render', filePath: null, code: 'cube(1);' }, {}, { kind: 'inline-scad', code: 'cube(1);', origin: 'unsaved' }],
    [{ kind: 'active-render', filePath: null }, {}, { kind: 'inline-scad', code: null, origin: 'unsaved', frozen: true }],
    [{ kind: 'scad-file', filePath: '/m/b.scad' }, {}, { kind: 'scad', path: '/m/b.scad' }],
    [{ kind: 'stl-file', filePath: '/m/c.stl' }, {}, { kind: 'stl', path: '/m/c.stl' }],
    [{ kind: 'mcp-openscad', code: 'sphere(2);' }, {}, { kind: 'inline-scad', code: 'sphere(2);', origin: 'mcp' }],
    [{ kind: 'derived', filePath: null }, { derivedFrom: ['a', 'b'], operation: 'subtract' }, { kind: 'derived', operation: 'subtract', operands: ['a', 'b'] }],
    [{ kind: 'hole', filePath: null }, { hole: { diameter: 5 }, scad: 'cylinder(d=5);' }, { kind: 'hole', hole: { diameter: 5 }, scad: 'cylinder(d=5);' }],
    [{ kind: 'derived', filePath: null }, { derivedFrom: ['a', 'h'], operation: 'subtract', hole: { diameter: 5 }, scad: 'cylinder(d=5);' },
      { kind: 'derived', operation: 'subtract', operands: ['a', 'h'], hole: { diameter: 5 }, scad: 'cylinder(d=5);' }],
  ];
  for (const [source, metadata, expected] of cases) {
    const projectSource = partSourceToProject({ source, metadata });
    assert.deepEqual(projectSource, expected, source.kind);
    const back = projectSourceToPart(projectSource);
    assert.equal(back.source.kind, source.kind, `${source.kind} kind round trip`);
    if (source.filePath) assert.equal(back.source.filePath, source.filePath);
    if (metadata.derivedFrom || metadata.hole) assert.deepEqual(back.metadata, metadata);
  }
});

test('project paths are relative with / separators and resolve back', () => {
  assert.deepEqual(toProjectPath('/work/proj/parts/a.scad', '/work/proj'), { value: 'parts/a.scad', portable: true });
  assert.deepEqual(toProjectPath('/work/shared/b.stl', '/work/proj'), { value: '../shared/b.stl', portable: true });
});

test('cached meshes are ordinary Z-up STLs that reload to the same viewport geometry', () => {
  const design = new THREE.BoxGeometry(2, 4, 6).toNonIndexed();
  design.translate(1, 2, 3);
  const viewport = createAssemblyGeometryFromDesignGeometry(design);
  const part = createAssemblyPart({ geometry: viewport });
  const stl = viewportPositionsToStl(part.geometry.getAttribute('position').array);
  const reopened = openAssemblyProject({
    doc: { parts: [{ id: 'p', name: 'P', source: { kind: 'stl', path: null }, transform: {} }] },
    meshes: { p: new Uint8Array(stl) },
  }).scene.parts[0];
  close(Array.from(reopened.geometry.getAttribute('position').array), Array.from(part.geometry.getAttribute('position').array), 'positions');
  // The cache is in OpenSCAD's frame: the box spans z 0..6 there.
  const zs = []; for (let i = 0; i < stl.readUInt32LE(80) * 3; i += 1) zs.push(stl.readFloatLE(84 + Math.floor(i / 3) * 50 + 12 + (i % 3) * 12 + 8));
  close([Math.min(...zs), Math.max(...zs)], [0, 6], 'scad z range');
});

function scenePart(id, source, metadata, transform, size) {
  const design = new THREE.BoxGeometry(...size).toNonIndexed();
  return createAssemblyPart({ id, name: id, source, metadata, transform, geometry: createAssemblyGeometryFromDesignGeometry(design) });
}

const boxes = (parts) => parts.map((part) => {
  const box = getAssemblyPartWorldBox(part);
  return [...box.min.toArray(), ...box.max.toArray()];
});

test('save then open keeps every part where it was, with relative paths and a cache', async (t) => {
  const dir = await tempDir(t);
  await fs.mkdir(path.join(dir, 'proj', 'parts'), { recursive: true });
  await fs.mkdir(path.join(dir, 'shared'), { recursive: true });
  const scadPath = path.join(dir, 'proj', 'parts', 'arm.scad');
  const stlPath = path.join(dir, 'shared', 'peg.stl');
  await fs.writeFile(scadPath, 'cube([4,6,8]);');
  await fs.writeFile(stlPath, 'solid x\nendsolid x\n');
  const scene = {
    parts: [
      scenePart('arm', { kind: 'active-render', filePath: scadPath }, {}, { position: [10, 5, -3], rotation: [31, 42, 53], scale: [2, 1, 1] }, [4, 6, 8]),
      scenePart('peg', { kind: 'stl-file', filePath: stlPath }, {}, { position: [-2, 0, 4], rotation: [0, 90, 0], scale: [1, 1, 1] }, [1, 1, 3]),
      scenePart('cut', { kind: 'derived', filePath: null }, { derivedFrom: ['arm', 'peg'], operation: 'subtract' }, {}, [2, 2, 2]),
    ],
    snap: { enabled: true, translateStepMm: 2, rotateStepDeg: 15 },
  };
  const projectPath = path.join(dir, 'proj', 'bench.forge3d');
  const { doc, meshes } = buildAssemblyProject(scene);
  const saved = await saveAssemblyProjectFile({ filePath: projectPath, doc, meshes });
  assert.deepEqual(saved.nonPortable, []);

  const text = await fs.readFile(projectPath, 'utf8');
  assert.doesNotMatch(text, /"position": \[\s*-?\d+(\.\d+)?,\s*-?\d+(\.\d+)?,\s*-?\d+(\.\d+)?\s*\][^]*"normal"/, 'no mesh arrays in the file');
  const written = JSON.parse(text);
  assert.equal(written.format, 'forge3d.assembly');
  assert.equal(written.version, 2);
  assert.match(written.guide, /forge3d-file-format\.md$/);
  assert.deepEqual(Object.keys(written.parts[0]), ['id', 'name', 'source', 'transform', 'visible', 'locked', 'build']);
  assert.deepEqual(written.parts[0].source, { kind: 'scad', path: 'parts/arm.scad', origin: 'design' });
  assert.deepEqual(written.parts[1].source, { kind: 'stl', path: '../shared/peg.stl' });
  assert.deepEqual(Object.keys(written.parts[0].build), ['lastGood'], 'no source hashes until a build records them');
  assert.equal(await fs.readFile(path.join(dir, 'proj', CACHE_DIR_NAME, '.gitignore'), 'utf8'), '*\n');
  await fs.access(path.join(dir, 'proj', CACHE_DIR_NAME, `${written.parts[0].build.lastGood}.stl`));

  const opened = await openAssemblyProjectFile(projectPath);
  assert.equal(opened.error, undefined);
  assert.deepEqual(opened.missingSources, []);
  assert.equal(opened.doc.parts[0].source.path, scadPath);
  const { scene: reopened, unavailable } = openAssemblyProject(opened);
  assert.deepEqual(unavailable, []);
  assert.deepEqual(reopened.parts.map((part) => part.source.kind), ['active-render', 'stl-file', 'derived']);
  assert.deepEqual(reopened.parts[2].metadata, { derivedFrom: ['arm', 'peg'], operation: 'subtract' });
  assert.equal(reopened.snap.translateStepMm, 2);
  close(boxes(reopened.parts).flat(), boxes(scene.parts).flat(), 'world bounding boxes', 1e-3);

  // Saving again with nothing changed is byte-identical: clean diffs.
  const again = buildAssemblyProject(reopened);
  await saveAssemblyProjectFile({ filePath: projectPath, ...again });
  assert.equal(await fs.readFile(projectPath, 'utf8'), text);

  await fs.rm(stlPath);
  assert.deepEqual((await openAssemblyProjectFile(projectPath)).missingSources, ['../shared/peg.stl']);
});

test('a version 1 scene migrates to a project with the same placement', async (t) => {
  const dir = await tempDir(t);
  const original = {
    parts: [scenePart('a', { kind: 'mcp-openscad', code: 'cube(3);' }, {}, { position: [3, 1, 2], rotation: [10, 20, 30], scale: [1, 2, 1] }, [3, 3, 3])],
  };
  const v1 = deserializeAssemblyScene(JSON.parse(JSON.stringify(serializeAssemblyScene(original))));
  const projectPath = path.join(dir, 'migrated.forge3d');
  await saveAssemblyProjectFile({ filePath: projectPath, ...buildAssemblyProject(v1) });
  const { scene } = openAssemblyProject(await openAssemblyProjectFile(projectPath));
  assert.deepEqual(scene.parts[0].source, { kind: 'mcp-openscad', code: 'cube(3);' });
  close(boxes(scene.parts).flat(), boxes(original.parts).flat(), 'migrated bounding box', 1e-3);
});

test('invalid project files are refused with a clear reason', async (t) => {
  const dir = await tempDir(t);
  const write = async (name, value) => {
    const file = path.join(dir, name);
    await fs.writeFile(file, typeof value === 'string' ? value : JSON.stringify(value));
    return (await openAssemblyProjectFile(file)).error;
  };
  assert.match(await write('a.forge3d', '{ nope'), /Could not read a\.forge3d/);
  assert.match(await write('b.forge3d', { format: 'other', version: 2, parts: [] }), /Unknown format/);
  assert.match(await write('c.forge3d', { format: 'forge3d.assembly', version: 3, parts: [] }), /Unsupported version 3/);
  assert.match(await write('d.forge3d', { format: 'forge3d.assembly', version: 2, parts: [{ id: 'x', source: { kind: 'stl' } }, { id: 'x', source: { kind: 'stl' } }] }), /Duplicate part id "x"/);
});
