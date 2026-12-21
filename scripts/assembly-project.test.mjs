import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as THREE from 'three';
import {
  buildAssemblyProject,
  collectAssemblyWatchPaths,
  computeAssemblyDirtySignature,
  openAssemblyProject,
  partSourceToProject,
  projectSourceToPart,
  scadPointToViewport,
  scadTransformToViewport,
  summarizeAssemblyProjectDiff,
  viewportPointToScad,
  viewportTransformToScad,
} from '../src/forge3d/assembly-project.js';
import {
  createAssemblyGeometryFromDesignGeometry,
  createAssemblyGeometryFromStlBytes,
  createAssemblyPart,
  deserializeAssemblyScene,
  getAssemblyPartWorldBox,
  serializeAssemblyScene,
} from '../src/forge3d/assembly.js';
import { applyAssemblyPartBuildResult } from '../src/forge3d/assembly-refresh.js';
import { buildAssemblyTransformMatrix } from '../src/forge3d/assembly-transform.js';
import { exportSceneToSTL } from '../src/forge3d/exporter.js';
import {
  CACHE_DIR_NAME,
  buildAssemblyProjectPart,
  evaluateAssemblyPartStatuses,
  openAssemblyProjectFile,
  paramsToDefineOverrides,
  pruneAssemblyCache,
  saveAssemblyProjectFile,
  sha256Hex,
  toProjectPath,
  viewportPositionsToStl,
} from '../electron/assembly-project-io.mjs';
import { resolveOpenScadLaunch } from '../electron/openscad-bin.mjs';
import { parseDependencyFile } from '../electron/openscad-deps.mjs';

const execFileAsync = promisify(execFile);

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
    const viaViewport = scadToViewport.clone().invert()
      .multiply(buildAssemblyTransformMatrix(viewport)).multiply(scadToViewport);
    close(viaViewport.toArray(), openScadMatrix(scad).toArray(), JSON.stringify(viewport));
  }
});

test('known values: Y-up position and vertical spin map to Z-up position and rotate([0,0,a])', () => {
  assert.deepEqual(viewportTransformToScad({ position: [10, 5, -3] }).position, [10, 3, 5]);
  assert.deepEqual(viewportTransformToScad({ rotation: [0, 90, 0] }).rotation, [0, 0, 90]);
  assert.deepEqual(viewportTransformToScad({ scale: [2, 3, 4] }).scale, [2, 4, 3]);
  assert.deepEqual(viewportPointToScad([10, 5, -3]), [10, 3, 5]);
  assert.deepEqual(scadPointToViewport([10, 3, 5]), [10, 5, -3]);
});

test('placements survive a round trip through the file frame', () => {
  for (const viewport of samples) {
    const back = scadTransformToViewport(viewportTransformToScad(viewport));
    close(buildAssemblyTransformMatrix(back).toArray(), buildAssemblyTransformMatrix(viewport).toArray(), JSON.stringify(viewport));
  }
});

test('every source kind maps to the file and back; params, profile, and unknown keys survive', () => {
  const cases = [
    [{ kind: 'active-render', filePath: '/m/a.scad' }, {}, { kind: 'scad', path: '/m/a.scad', origin: 'design' }],
    [{ kind: 'active-render', filePath: null, code: 'cube(1);' }, {}, { kind: 'inline-scad', code: 'cube(1);', origin: 'unsaved' }],
    [{ kind: 'active-render', filePath: null }, {}, { kind: 'inline-scad', code: null, origin: 'unsaved', frozen: true }],
    [
      { kind: 'scad-file', filePath: '/m/b.scad', params: { width: 72, label: '"A"' }, profile: 'quick' },
      {},
      { kind: 'scad', path: '/m/b.scad', params: { label: '"A"', width: 72 }, profile: 'quick' },
    ],
    [{ kind: 'stl-file', filePath: '/m/c.stl' }, {}, { kind: 'stl', path: '/m/c.stl' }],
    [{ kind: 'mcp-openscad', code: 'sphere(2);', profile: 'final' }, {}, { kind: 'inline-scad', code: 'sphere(2);', origin: 'mcp', profile: 'final' }],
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
    if (source.params) assert.deepEqual(back.source.params, expected.params);
    if (source.profile) assert.equal(back.source.profile, expected.profile);
    if (metadata.derivedFrom || metadata.hole) assert.deepEqual(back.metadata, metadata);
  }

  // Extra custom keys survive open -> save round trip.
  const custom = projectSourceToPart({ kind: 'scad', path: '/m/b.scad', note: 'keep-me' });
  assert.equal(partSourceToProject({ source: custom.source, metadata: {} }).note, 'keep-me');
});

test('paramsToDefineOverrides places quick profile defaults before explicit params', () => {
  assert.deepEqual(
    paramsToDefineOverrides({ width: 72, $fn: 64, label: '"A"', flag: true }, 'quick'),
    ['$fn=28', '$fa=14', '$fs=1.5', '$fn=64', 'flag=true', 'label="A"', 'width=72'],
  );
  assert.deepEqual(paramsToDefineOverrides({ width: 72 }, 'final'), ['width=72']);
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
  const zs = [];
  for (let i = 0; i < stl.readUInt32LE(80) * 3; i += 1) {
    zs.push(stl.readFloatLE(84 + Math.floor(i / 3) * 50 + 12 + (i % 3) * 12 + 8));
  }
  close([Math.min(...zs), Math.max(...zs)], [0, 6], 'scad z range');
});

function scenePart(id, source, metadata, transform, size, build = null) {
  const design = new THREE.BoxGeometry(...size).toNonIndexed();
  return createAssemblyPart({ id, name: id, source, metadata, transform, build, geometry: createAssemblyGeometryFromDesignGeometry(design) });
}

const boxes = (parts) => parts.map((part) => {
  const box = getAssemblyPartWorldBox(part);
  return [...box.min.toArray(), ...box.max.toArray()];
});

test('save then open keeps every part, params, profile, and measurements with relative paths and a cache', async (t) => {
  const dir = await tempDir(t);
  await fs.mkdir(path.join(dir, 'proj', 'parts'), { recursive: true });
  await fs.mkdir(path.join(dir, 'shared'), { recursive: true });
  const scadPath = path.join(dir, 'proj', 'parts', 'arm.scad');
  const stlPath = path.join(dir, 'shared', 'peg.stl');
  await fs.writeFile(scadPath, 'cube([4,6,8]);');
  await fs.writeFile(stlPath, 'solid x\nendsolid x\n');
  const scene = {
    parts: [
      scenePart('arm', { kind: 'active-render', filePath: scadPath, params: { width: 72 }, profile: 'final' }, {}, { position: [10, 5, -3], rotation: [31, 42, 53], scale: [2, 1, 1] }, [4, 6, 8]),
      scenePart('peg', { kind: 'stl-file', filePath: stlPath }, {}, { position: [-2, 0, 4], rotation: [0, 90, 0], scale: [1, 1, 1] }, [1, 1, 3]),
      scenePart('cut', { kind: 'derived', filePath: null }, { derivedFrom: ['arm', 'peg'], operation: 'subtract' }, {}, [2, 2, 2]),
    ],
    snap: { enabled: true, translateStepMm: 2, rotateStepDeg: 15 },
  };
  const measurement = {
    enabled: false,
    points: [],
    distance: null,
    history: [{
      id: 'm-1',
      label: 'arm -> peg',
      distance: 15,
      createdAt: 1700000000000,
      points: [
        { position: [10, 5, -3], partId: 'arm' },
        { position: [-2, 5, 6], partId: 'peg' },
      ],
    }],
  };
  const projectPath = path.join(dir, 'proj', 'bench.forge3d');
  const { doc, meshes } = buildAssemblyProject(scene, measurement);
  const saved = await saveAssemblyProjectFile({ filePath: projectPath, doc, meshes });
  assert.deepEqual(saved.nonPortable, []);

  const text = await fs.readFile(projectPath, 'utf8');
  assert.doesNotMatch(text, /"position": \[\s*-?\d+(\.\d+)?,\s*-?\d+(\.\d+)?,\s*-?\d+(\.\d+)?\s*\][^]*"normal"/, 'no mesh arrays in the file');
  const written = JSON.parse(text);
  assert.equal(written.format, 'forge3d.assembly');
  assert.equal(written.version, 2);
  assert.match(written.guide, /forge3d-file-format\.md$/);
  assert.deepEqual(Object.keys(written.parts[0]), ['id', 'name', 'source', 'transform', 'visible', 'locked', 'build']);
  assert.deepEqual(written.parts[0].source, { kind: 'scad', path: 'parts/arm.scad', origin: 'design', params: { width: 72 }, profile: 'final' });
  assert.deepEqual(written.parts[1].source, { kind: 'stl', path: '../shared/peg.stl' });
  assert.deepEqual(Object.keys(written.parts[0].build), ['lastGood'], 'no source hashes until a build records them');
  assert.deepEqual(written.measurements[0].points[0].position, [10, 3, 5], 'measurements saved in Z-up SCAD frame');
  assert.equal(await fs.readFile(path.join(dir, 'proj', CACHE_DIR_NAME, '.gitignore'), 'utf8'), '*\n');
  await fs.access(path.join(dir, 'proj', CACHE_DIR_NAME, `${written.parts[0].build.lastGood}.stl`));

  const opened = await openAssemblyProjectFile(projectPath);
  assert.equal(opened.error, undefined);
  assert.deepEqual(opened.missingSources, []);
  assert.equal(opened.doc.parts[0].source.path, scadPath);
  const { scene: reopened, measurement: reopenedMeasurement, unavailable } = openAssemblyProject(opened);
  assert.deepEqual(unavailable, []);
  assert.deepEqual(reopened.parts.map((part) => part.source.kind), ['active-render', 'stl-file', 'derived']);
  assert.deepEqual(reopened.parts[0].source.params, { width: 72 });
  assert.equal(reopened.parts[0].source.profile, 'final');
  assert.deepEqual(reopened.parts[2].metadata, { derivedFrom: ['arm', 'peg'], operation: 'subtract' });
  assert.equal(reopened.snap.translateStepMm, 2);
  assert.deepEqual(reopenedMeasurement.history, measurement.history, 'measurements round-trip back to viewport coordinates');
  close(boxes(reopened.parts).flat(), boxes(scene.parts).flat(), 'world bounding boxes', 1e-3);

  // Saving again with nothing changed is byte-identical: clean diffs.
  const again = buildAssemblyProject(reopened, reopenedMeasurement);
  await saveAssemblyProjectFile({ filePath: projectPath, ...again });
  assert.equal(await fs.readFile(projectPath, 'utf8'), text);

  await fs.rm(stlPath);
  const afterMissing = await openAssemblyProjectFile(projectPath);
  assert.deepEqual(afterMissing.missingSources, ['../shared/peg.stl']);
  assert.equal(afterMissing.partStatuses.peg.status, 'missing');
});

test('build.sources hashes detect source edits, dependency edits, params edits, missing files, and portable folder copies', async (t) => {
  const dir = await tempDir(t);
  const projDir = path.join(dir, 'machine-a');
  const libPath = path.join(projDir, 'lib', 'dims.scad');
  const armPath = path.join(projDir, 'parts', 'arm.scad');
  await fs.mkdir(path.dirname(libPath), { recursive: true });
  await fs.mkdir(path.dirname(armPath), { recursive: true });
  await fs.writeFile(libPath, 'w = 20;\n');
  await fs.writeFile(armPath, 'include <../lib/dims.scad>\ncube([w, 10, 5]);\n');

  const boxStl = viewportPositionsToStl(
    createAssemblyGeometryFromDesignGeometry(new THREE.BoxGeometry(20, 10, 5).toNonIndexed()).getAttribute('position').array,
  );
  const mockRenderScad = async ({ sourcePath }) => ({
    stlBuffer: boxStl,
    dependencies: [sourcePath, libPath],
    stdout: '',
    stderr: '',
  });

  const built = await buildAssemblyProjectPart({
    part: { id: 'arm', name: 'Arm', source: { kind: 'scad', path: armPath, params: { h: 5 }, profile: 'final' } },
    projectDir: projDir,
    renderScad: mockRenderScad,
    openscadVersion: '2026.10.01',
  });
  assert.equal(built.ok, true);
  assert.ok(built.build.sources[armPath].startsWith('sha256:'));
  assert.ok(built.build.sources[libPath].startsWith('sha256:'));
  assert.equal(built.build.openscadVersion, '2026.10.01');

  const part = createAssemblyPart({
    id: 'arm',
    name: 'Arm',
    source: { kind: 'scad-file', filePath: armPath, params: { h: 5 }, profile: 'final' },
    build: built.build,
    geometry: createAssemblyGeometryFromStlBytes(built.stlBuffer),
    transform: { position: [5, 0, -2], rotation: [0, 45, 0], scale: [1, 1, 1] },
  });
  assert.deepEqual(collectAssemblyWatchPaths({ parts: [part] }), [libPath, armPath].sort());

  const projectPath = path.join(projDir, 'rig.forge3d');
  await saveAssemblyProjectFile({ filePath: projectPath, ...buildAssemblyProject({ parts: [part] }) });
  const diskDoc = JSON.parse(await fs.readFile(projectPath, 'utf8'));
  assert.deepEqual(Object.keys(diskDoc.parts[0].build.sources), ['lib/dims.scad', 'parts/arm.scad']);

  // Reopen -> current.
  const openedClean = await openAssemblyProjectFile(projectPath);
  assert.equal(openedClean.partStatuses.arm.status, 'current');

  // Copy whole folder to another path (portable macOS -> Windows check) -> still current!
  const copiedDir = path.join(dir, 'machine-b');
  await fs.cp(projDir, copiedDir, { recursive: true });
  const openedCopy = await openAssemblyProjectFile(path.join(copiedDir, 'rig.forge3d'));
  assert.equal(openedCopy.partStatuses.arm.status, 'current');

  // Edit included dependency -> stale!
  await fs.writeFile(libPath, 'w = 30;\n');
  const openedAfterDepEdit = await openAssemblyProjectFile(projectPath);
  assert.equal(openedAfterDepEdit.partStatuses.arm.status, 'stale');
  assert.deepEqual(openedAfterDepEdit.partStatuses.arm.changedPaths, ['lib/dims.scad']);

  // Revert dependency -> current again!
  await fs.writeFile(libPath, 'w = 20;\n');
  assert.equal((await openAssemblyProjectFile(projectPath)).partStatuses.arm.status, 'current');

  // Edit params in .forge3d -> stale!
  diskDoc.parts[0].source.params.h = 12;
  await fs.writeFile(projectPath, `${JSON.stringify(diskDoc, null, 2)}\n`);
  const openedAfterParamEdit = await openAssemblyProjectFile(projectPath);
  assert.equal(openedAfterParamEdit.partStatuses.arm.status, 'stale');

  // Delete dependency -> missing!
  await fs.rm(libPath);
  const openedMissingDep = await openAssemblyProjectFile(projectPath);
  assert.equal(openedMissingDep.partStatuses.arm.status, 'missing');
  assert.deepEqual(openedMissingDep.partStatuses.arm.missingPaths, ['lib/dims.scad']);
});

test('cache pruning removes orphaned STLs while preserving active and sibling project caches', async (t) => {
  const dir = await tempDir(t);
  const projA = path.join(dir, 'a.forge3d');
  const projB = path.join(dir, 'b.forge3d');
  const sceneA = { parts: [scenePart('a', { kind: 'stl-file', filePath: null }, {}, {}, [2, 2, 2])] };
  const sceneB = { parts: [scenePart('b', { kind: 'stl-file', filePath: null }, {}, {}, [4, 4, 4])] };

  await saveAssemblyProjectFile({ filePath: projA, ...buildAssemblyProject(sceneA) });
  await saveAssemblyProjectFile({ filePath: projB, ...buildAssemblyProject(sceneB) });
  const keyA = JSON.parse(await fs.readFile(projA, 'utf8')).parts[0].build.lastGood;
  const keyB = JSON.parse(await fs.readFile(projB, 'utf8')).parts[0].build.lastGood;

  // Seed an orphan cache file.
  const orphanKey = sha256Hex(Buffer.from('stale-orphan-stl'));
  const cacheDir = path.join(dir, CACHE_DIR_NAME);
  await fs.writeFile(path.join(cacheDir, `${orphanKey}.stl`), 'orphan');

  // Re-saving projA prunes the orphan, preserves projA's key, projB's key, and .gitignore.
  const saved = await saveAssemblyProjectFile({ filePath: projA, ...buildAssemblyProject(sceneA) });
  assert.equal(saved.prunedCacheCount, 1);
  const remaining = (await fs.readdir(cacheDir)).sort();
  assert.deepEqual(remaining, ['.gitignore', `${keyA}.stl`, `${keyB}.stl`].sort());

  // Direct prune call is a clean no-op once pruned.
  const second = await pruneAssemblyCache(dir);
  assert.deepEqual(second.removed, []);
});

test('dirty signature ignores selection and build cache while detecting user edits, and diff summarizes changes', () => {
  const partA = scenePart('a', { kind: 'scad-file', filePath: '/p/a.scad', params: { w: 10 } }, {}, { position: [0, 0, 0] }, [2, 2, 2]);
  const sig1 = computeAssemblyDirtySignature({ parts: [partA], selectedPartId: 'a', snap: { enabled: true, translateStepMm: 1, rotateStepDeg: 15 } });
  const sig2 = computeAssemblyDirtySignature({ parts: [{ ...partA, status: 'stale', build: { lastGood: '0'.repeat(64) } }], selectedPartId: null, snap: { enabled: true, translateStepMm: 1, rotateStepDeg: 15 } });
  assert.equal(sig1, sig2);

  const moved = { ...partA, transform: { ...partA.transform, position: [10, 0, 0] } };
  const sigMoved = computeAssemblyDirtySignature({ parts: [moved], snap: { enabled: true, translateStepMm: 1, rotateStepDeg: 15 } });
  assert.notEqual(sig1, sigMoved);

  const localDoc = buildAssemblyProject({ parts: [partA] }).doc;
  const externalDoc = buildAssemblyProject({ parts: [moved, scenePart('b', { kind: 'stl-file', filePath: '/p/b.stl' }, {}, {}, [1, 1, 1])] }).doc;
  const summary = summarizeAssemblyProjectDiff(localDoc, externalDoc);
  assert.match(summary, /1 added \(b\)/);
  assert.match(summary, /1 moved \(a\)/);
});

test('a version 1 scene migrates to a project with the same placement, and invalid v1 scenes are rejected', async (t) => {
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

  assert.throws(() => deserializeAssemblyScene({ version: 999, parts: [] }), /Unsupported legacy scene version 999/);
  assert.throws(() => deserializeAssemblyScene({ version: 1, parts: [{ id: 'bad', geometry: { position: [1, 2], normal: [1, 2] } }] }), /invalid geometry arrays/);
  assert.throws(() => deserializeAssemblyScene({ unrelated: true }), /Unsupported legacy scene version/);
});

test('schema file exists and invalid v2 project files are refused with a clear reason', async (t) => {
  const schemaPath = new URL('../docs/schemas/forge3d-assembly-v2.schema.json', import.meta.url);
  const schema = JSON.parse(await fs.readFile(schemaPath, 'utf8'));
  assert.equal(schema.properties.format.const, 'forge3d.assembly');
  assert.equal(schema.properties.version.const, 2);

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
  assert.match(await write('e.forge3d', { format: 'forge3d.assembly', version: 2, parts: [{ id: 'x', source: { kind: 'scad', path: 'a.scad', profile: 'ultra' } }] }), /invalid render profile/);
  assert.match(await write('f.forge3d', { format: 'forge3d.assembly', version: 2, parts: [{ id: 'x', source: { kind: 'scad', path: 'a.scad', params: { '1bad': 5 } } }] }), /invalid parameter name/);
  assert.match(await write('g.forge3d', { format: 'forge3d.assembly', version: 2, parts: [{ id: 'x', source: { kind: 'scad', path: 'a.scad' }, transform: { position: [1, 2] } }] }), /transform\.position must be a 3-number array/);
  assert.match(await write('h.forge3d', { format: 'forge3d.assembly', version: 2, parts: [], measurements: [{ id: 'm', distance: -1, points: [] }] }), /finite non-negative "distance"/);
});

// End-to-end #10 + #17 proof with real OpenSCAD: two source files (one with an
// included library, one with -D params), edit each, detect stale, rebuild while
// preserving placement, save, reopen, and export STL.
const openscadLaunch = resolveOpenScadLaunch();
test('end-to-end with real OpenSCAD: two SCAD parts, edit, stale, rebuild, save, reopen, export', { skip: !openscadLaunch.command }, async (t) => {
  const dir = await tempDir(t);
  const libPath = path.join(dir, 'lib', 'size.scad');
  const partAPath = path.join(dir, 'parts', 'base.scad');
  const partBPath = path.join(dir, 'parts', 'peg.scad');
  await fs.mkdir(path.dirname(libPath), { recursive: true });
  await fs.mkdir(path.dirname(partAPath), { recursive: true });
  await fs.writeFile(libPath, 'base_w = 10;\n');
  await fs.writeFile(partAPath, 'include <../lib/size.scad>\ncube([base_w, 10, 4]);\n');
  await fs.writeFile(partBPath, 'h = 6;\ncube([4, 4, h]);\n');

  const renderScad = async ({ sourcePath, defineOverrides = [] }) => {
    const outPath = path.join(dir, `out-${Math.random().toString(36).slice(2)}.stl`);
    const depPath = `${outPath}.d`;
    const args = [
      ...(openscadLaunch.argsPrefix || []),
      ...defineOverrides.flatMap((entry) => ['-D', entry]),
      '-d', depPath,
      '-o', outPath,
      sourcePath,
    ];
    try {
      const { stdout, stderr } = await execFileAsync(openscadLaunch.command, args, { cwd: path.dirname(sourcePath) });
      const stlBuffer = await fs.readFile(outPath);
      const dependencies = parseDependencyFile(await fs.readFile(depPath, 'utf8').catch(() => ''));
      return { stlBuffer, dependencies, stdout, stderr };
    } finally {
      await fs.unlink(outPath).catch(() => {});
      await fs.unlink(depPath).catch(() => {});
    }
  };

  const buildA1 = await buildAssemblyProjectPart({
    part: { id: 'base', name: 'Base', source: { kind: 'scad', path: partAPath } },
    projectDir: dir,
    renderScad,
    openscadVersion: openscadLaunch.version,
  });
  const buildB1 = await buildAssemblyProjectPart({
    part: { id: 'peg', name: 'Peg', source: { kind: 'scad', path: partBPath, params: { h: 8 }, profile: 'final' } },
    projectDir: dir,
    renderScad,
    openscadVersion: openscadLaunch.version,
  });
  assert.equal(buildA1.ok, true);
  assert.equal(buildB1.ok, true);

  let partA = createAssemblyPart({
    id: 'base',
    name: 'Base',
    source: { kind: 'scad-file', filePath: partAPath },
    build: buildA1.build,
    geometry: createAssemblyGeometryFromStlBytes(buildA1.stlBuffer),
    transform: { position: [12, 0, -4], rotation: [0, 90, 0], scale: [1, 1, 1] },
  });
  let partB = createAssemblyPart({
    id: 'peg',
    name: 'Peg',
    source: { kind: 'scad-file', filePath: partBPath, params: { h: 8 }, profile: 'final' },
    build: buildB1.build,
    geometry: createAssemblyGeometryFromStlBytes(buildB1.stlBuffer),
    transform: { position: [-5, 4, 2], rotation: [0, 0, 0], scale: [1, 1, 1] },
  });

  // Verify -D param h=8 actually took effect on peg (Y height in viewport = 8).
  const pegBox1 = getAssemblyPartWorldBox(partB).getSize(new THREE.Vector3());
  close([pegBox1.x, pegBox1.y, pegBox1.z], [4, 8, 4], 'initial peg size with -D h=8', 1e-2);

  // Edit both sources on disk (base via its included library, peg directly).
  await fs.writeFile(libPath, 'base_w = 24;\n');
  await fs.writeFile(partBPath, 'h = 6;\ncube([6, 6, h]);\n');

  const statuses = await evaluateAssemblyPartStatuses({
    parts: buildAssemblyProject({ parts: [partA, partB] }).doc.parts,
    projectDir: dir,
    meshes: { base: [1], peg: [1] },
  });
  assert.equal(statuses.base.status, 'stale');
  assert.equal(statuses.peg.status, 'stale');

  // Rebuild both and verify transforms are preserved while geometry updates.
  const buildA2 = await buildAssemblyProjectPart({
    part: { id: 'base', name: 'Base', source: { kind: 'scad', path: partAPath } },
    projectDir: dir,
    renderScad,
    openscadVersion: openscadLaunch.version,
  });
  const buildB2 = await buildAssemblyProjectPart({
    part: { id: 'peg', name: 'Peg', source: { kind: 'scad', path: partBPath, params: { h: 12 }, profile: 'final' } },
    projectDir: dir,
    renderScad,
    openscadVersion: openscadLaunch.version,
  });
  partA = applyAssemblyPartBuildResult(partA, { ok: true, stl: buildA2.stlBuffer, build: buildA2.build });
  partB = applyAssemblyPartBuildResult({ ...partB, source: { ...partB.source, params: { h: 12 } } }, { ok: true, stl: buildB2.stlBuffer, build: buildB2.build });
  assert.deepEqual(partA.transform, { position: [12, 0, -4], rotation: [0, 90, 0], scale: [1, 1, 1] });
  assert.deepEqual(partB.transform, { position: [-5, 4, 2], rotation: [0, 0, 0], scale: [1, 1, 1] });
  const pegBox2 = getAssemblyPartWorldBox(partB).getSize(new THREE.Vector3());
  close([pegBox2.x, pegBox2.y, pegBox2.z], [6, 12, 6], 'rebuilt peg size with -D h=12', 1e-2);

  // Save, reopen, verify both parts are current and export combined STL.
  const projectPath = path.join(dir, 'two-parts.forge3d');
  await saveAssemblyProjectFile({ filePath: projectPath, ...buildAssemblyProject({ parts: [partA, partB] }) });
  const reopenedFile = await openAssemblyProjectFile(projectPath);
  assert.equal(reopenedFile.partStatuses.base.status, 'current');
  assert.equal(reopenedFile.partStatuses.peg.status, 'current');
  const { scene: reopenedScene } = openAssemblyProject(reopenedFile);
  close(boxes(reopenedScene.parts).flat(), boxes([partA, partB]).flat(), 'reopened world boxes', 1e-2);

  const exportGroup = new THREE.Group();
  for (const part of reopenedScene.parts) {
    const mesh = new THREE.Mesh(part.geometry);
    mesh.position.set(...part.transform.position);
    mesh.rotation.set(...part.transform.rotation.map(THREE.MathUtils.degToRad));
    mesh.scale.set(...part.transform.scale);
    exportGroup.add(mesh);
  }
  const stlText = exportSceneToSTL(exportGroup);
  assert.match(stlText, /^solid /);
  assert.match(stlText, /facet normal/);
});
