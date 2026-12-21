import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import * as THREE from 'three';
import { appendMeasurementPick, clearMeasurementDraft } from '../src/forge3d/measurement.js';
import { createHoleTool } from '../src/forge3d/surface-hole.js';
import { createAssemblyPart, serializeAssemblyScene, deserializeAssemblyScene } from '../src/forge3d/assembly.js';
import { createAssemblyBooleanIntent, createDerivedBooleanPart } from '../src/forge3d/assembly-boolean.js';
import { buildAssemblyTransformMatrix, viewportToScadMatrix } from '../src/forge3d/assembly-transform.js';
import { createOpenScadBooleanAdapter } from '../electron/assembly-boolean-openscad.mjs';
import { resolveOpenScadLaunch } from '../electron/openscad-bin.mjs';

const execFileAsync = promisify(execFile);
const installedOpenScad = resolveOpenScadLaunch();

async function nativeSubtract(basePart, cutterPart) {
  const intent = createAssemblyBooleanIntent({ operation: 'subtract', operands: [basePart, cutterPart] });
  const adapter = createOpenScadBooleanAdapter({
    createWorkDir: () => fs.mkdtemp(path.join(os.tmpdir(), 'forge3d-viewport-hole-')),
    renderInput: async (inputPath, outputPath, { cwd }) => {
      const { stdout, stderr } = await execFileAsync(
        installedOpenScad.command,
        [...installedOpenScad.argsPrefix, '-o', outputPath, inputPath],
        { cwd, encoding: 'utf8' },
      );
      return { stlBuffer: await fs.readFile(outputPath), stdout, stderr };
    },
  });
  const result = await adapter.run(intent);
  return createDerivedBooleanPart({ intent, result: { ...result, stl: result.stlBuffer } });
}

const near = (actual, expected, epsilon = 1e-5) => assert.ok(Math.abs(actual - expected) < epsilon, `${actual} != ${expected}`);
function volume(geometry) {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  const p = g.getAttribute('position');
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  let result = 0;
  for (let i = 0; i < p.count; i += 3) result += a.fromBufferAttribute(p, i).dot(b.fromBufferAttribute(p, i + 1).cross(c.fromBufferAttribute(p, i + 2))) / 6;
  return Math.abs(result);
}

test('surface picks preserve real coordinates, show a 3-4-5 distance, and begin a fresh pair', () => {
  let state = {};
  for (const position of [[12, -8, 5], [15, -4, 5]]) state = appendMeasurementPick(state, { position, partId: 'a' }, () => 'Part').nextMeasurement;
  near(state.distance, 5);
  assert.deepEqual(state.points[0].position, [12, -8, 5]);
  assert.equal(state.history.length, 1);
  state = appendMeasurementPick(state, { position: [100, 0, 0] }, () => 'Part').nextMeasurement;
  assert.equal(state.points.length, 1);
  assert.equal(state.distance, null);
  assert.equal(clearMeasurementDraft(state).enabled, false);
});

test('through-hole removes the expected cylinder volume and retains source and cutter through scene round-trip', async () => {
  const part = createAssemblyPart({ name: 'Block', geometry: new THREE.BoxGeometry(20, 10, 20).toNonIndexed() });
  const tool = createHoleTool(part, { position: [0, 5, 0], normal: [0, 1, 0] }, 4);
  const cutter = createAssemblyPart({ name: 'Cutter', source: { kind: 'hole', filePath: null }, geometry: tool.geometry, visible: false, metadata: { scad: tool.scad } });
  const polygonArea = 64 / 2 * 2 ** 2 * Math.sin(2 * Math.PI / 64);
  near(volume(part.geometry), 4000);
  near(volume(tool.geometry), polygonArea * tool.depth, 0.01);
  if (installedOpenScad.command) {
    const result = await nativeSubtract(part, cutter);
    near(volume(result.geometry), 4000 - polygonArea * 10, 0.05);
  }
  const restored = deserializeAssemblyScene(serializeAssemblyScene({ parts: [part, cutter] }));
  assert.equal(restored.parts[1].visible, false);
  assert.equal(restored.parts[1].metadata.scad, tool.scad);
  near(volume(restored.parts[1].geometry), volume(tool.geometry));
});

test('surface normal and SCAD frame agree for rotated, nonuniformly scaled parts', async () => {
  const part = createAssemblyPart({ geometry: new THREE.BoxGeometry(20, 10, 14).toNonIndexed(), transform: { position: [13, 27, -8], rotation: [33, -19, 61], scale: [2, 0.6, 1.5] } });
  const matrix = buildAssemblyTransformMatrix(part.transform);
  const point = new THREE.Vector3(0, 5, 0).applyMatrix4(matrix);
  const normal = new THREE.Vector3(0, 1, 0).applyMatrix3(new THREE.Matrix3().getNormalMatrix(matrix)).normalize();
  const tool = createHoleTool(part, { position: point.toArray(), normal: normal.toArray() }, 3);
  const rows = JSON.parse(tool.scad.match(/multmatrix\((.*)\)/)[1]);
  const scadMatrix = new THREE.Matrix4().set(...rows.flat());
  const scadCenter = new THREE.Vector3().applyMatrix4(scadMatrix);
  near(scadCenter.distanceTo(new THREE.Vector3(...tool.center).applyMatrix4(viewportToScadMatrix())), 0);
  const scadAxis = new THREE.Vector3(0, 0, 1).transformDirection(scadMatrix);
  near(scadAxis.distanceTo(normal.clone().transformDirection(viewportToScadMatrix())), 0);
  if (installedOpenScad.command) {
    const cutter = createAssemblyPart({ name: 'Cutter', source: { kind: 'hole', filePath: null }, geometry: tool.geometry, visible: false, metadata: { scad: tool.scad } });
    const result = await nativeSubtract(part, cutter);
    const transformedVolume = 20 * 10 * 14 * 2 * 0.6 * 1.5;
    assert.ok(volume(result.geometry) < transformedVolume - 1);
    assert.ok(volume(result.geometry) > 0);
  }
});

test('invalid hole sizes and surface normals are rejected', () => {
  const part = createAssemblyPart({ geometry: new THREE.BoxGeometry(10, 10, 10) });
  for (const d of [0, -1, NaN, Infinity, 10001]) assert.throws(() => createHoleTool(part, { position: [0, 5, 0], normal: [0, 1, 0] }, d));
  assert.throws(() => createHoleTool(part, { position: [0, 5, 0], normal: [0, 0, 0] }, 3));
});
