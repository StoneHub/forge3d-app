import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import * as THREE from 'three';
import { openAssemblyProjectFile, saveAssemblyProjectFile } from '../electron/assembly-project-io.mjs';
import { buildAssemblyProject, openAssemblyProject } from '../src/forge3d/assembly-project.js';
import { createAssemblyPart, deserializeAssemblyScene, serializeAssemblyScene } from '../src/forge3d/assembly.js';

// Run the production Save and Open callbacks against the real main-process file
// code, so what the user is told is checked without opening a window or dialog.
const source = fs.readFileSync(new URL('../src/Forge3D.jsx', import.meta.url), 'utf8');
function callback(name, next) {
  const start = source.indexOf(`  const ${name} = useCallback`);
  const end = source.indexOf(`  const ${next} = useCallback`, start);
  assert.ok(start >= 0 && end > start, name);
  return source.slice(start, end);
}

function tempDir(t) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'forge3d-project-flow-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function scene(dir) {
  const partPath = path.join(dir, 'parts', 'arm.scad');
  fs.mkdirSync(path.dirname(partPath), { recursive: true });
  fs.writeFileSync(partPath, 'cube([20, 10, 4]);\n');
  const geometry = new THREE.BoxGeometry(20, 4, 10).toNonIndexed();
  return {
    partPath,
    assemblyScene: {
      parts: [createAssemblyPart({
        id: 'arm', name: 'arm.scad', geometry,
        source: { kind: 'scad-file', filePath: partPath },
        transform: { position: [-10, 0, 5], rotation: [0, 30, 0], scale: [1, 1, 1] },
      })],
      selectedPartId: 'arm',
      snap: { enabled: true, translateStepMm: 1, rotateStepDeg: 15 },
    },
  };
}

function harness({ assemblyScene = { parts: [] }, assemblyScenePath = null, forgeAPI }) {
  const state = { status: null, logs: ['earlier output'], scene: null, scenePath: assemblyScenePath };
  const env = {
    useCallback: (fn) => fn,
    assemblyScene, assemblyScenePath, currentFileName: 'bench.scad', forgeAPI,
    buildAssemblyProject, openAssemblyProject, deserializeAssemblyScene,
    DEFAULT_ASSEMBLY_MEASUREMENT: {},
    setStatusMessage: (message) => { state.status = message; },
    // Copy out of the vm realm so deepEqual compares plain arrays.
    setResult: (update) => { state.logs = [...update({ logs: state.logs }).logs]; },
    setAssemblyScenePath: (value) => { state.scenePath = value; },
    replaceAssemblySceneWithoutHistory: (next) => { state.scene = next; },
    setAssemblyMeasurement() {}, setMode() {}, setSidebarTab() {}, setSidebarOpen() {}, queueAssemblyFitView() {},
  };
  vm.runInNewContext(
    callback('handleSaveAssemblyScene', 'handleOpenAssemblyScene')
      + callback('handleOpenAssemblyScene', 'terminateBooleanWorker')
      + ';globalThis.save = handleSaveAssemblyScene; globalThis.open = handleOpenAssemblyScene;', env,
  );
  return { env, state };
}

test('Save writes a .forge3d project and reports it in the Console', async (t) => {
  const dir = tempDir(t);
  const filePath = path.join(dir, 'bench.forge3d');
  const { assemblyScene } = scene(dir);
  const { env, state } = harness({
    assemblyScene,
    forgeAPI: { saveAssemblyProject: ({ doc, meshes }) => saveAssemblyProjectFile({ filePath, doc, meshes }) },
  });
  await env.save();
  assert.equal(state.status, 'Saved bench.forge3d');
  assert.deepEqual(state.logs, ['earlier output', 'Saved bench.forge3d']);
  assert.equal(state.scenePath, filePath);
  const doc = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  assert.deepEqual(doc.parts[0].source, { kind: 'scad', path: 'parts/arm.scad' });
});

test('Open names a missing source in the Console, and still opens the cached mesh', async (t) => {
  const dir = tempDir(t);
  const filePath = path.join(dir, 'bench.forge3d');
  const { assemblyScene, partPath } = scene(dir);
  const built = buildAssemblyProject(assemblyScene);
  await saveAssemblyProjectFile({ filePath, ...built });
  fs.rmSync(partPath);

  const { env, state } = harness({
    forgeAPI: { openAssemblyScene: async () => ({ type: 'project', filePath, name: 'bench.forge3d', ...(await openAssemblyProjectFile(filePath)) }) },
  });
  await env.open();
  const expected = 'Opened bench.forge3d (missing source: parts/arm.scad)';
  assert.equal(state.status, expected);
  assert.deepEqual(state.logs, ['earlier output', expected]);
  assert.equal(state.scene.parts.length, 1);
  assert.deepEqual(state.scene.parts[0].transform.position, [-10, 0, 5]);
});

test('Open of a version 1 scene says Save will write a .forge3d project', async (t) => {
  const dir = tempDir(t);
  const { assemblyScene } = scene(dir);
  const content = JSON.stringify(serializeAssemblyScene(assemblyScene));
  const { env, state } = harness({
    forgeAPI: { openAssemblyScene: async () => ({ type: 'scene-v1', filePath: path.join(dir, 'old.forge3dscene.json'), name: 'old.forge3dscene.json', content }) },
  });
  await env.open();
  const expected = 'Opened old.forge3dscene.json (version 1 scene; Save writes a .forge3d project beside it)';
  assert.equal(state.status, expected);
  assert.deepEqual(state.logs, ['earlier output', expected]);
  assert.equal(state.scene.parts.length, 1);
});

test('Open with nothing to report leaves the Console alone', async (t) => {
  const dir = tempDir(t);
  const filePath = path.join(dir, 'bench.forge3d');
  const { assemblyScene } = scene(dir);
  await saveAssemblyProjectFile({ filePath, ...buildAssemblyProject(assemblyScene) });
  const { env, state } = harness({
    forgeAPI: { openAssemblyScene: async () => ({ type: 'project', filePath, name: 'bench.forge3d', ...(await openAssemblyProjectFile(filePath)) }) },
  });
  await env.open();
  assert.equal(state.status, 'Opened bench.forge3d');
  assert.deepEqual(state.logs, ['earlier output']);
});

test('a fresh clone without the cache opens, and Save keeps every part', async (t) => {
  const dir = tempDir(t);
  const filePath = path.join(dir, 'bench.forge3d');
  const { assemblyScene } = scene(dir);
  await saveAssemblyProjectFile({ filePath, ...buildAssemblyProject(assemblyScene) });
  const before = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  fs.rmSync(path.join(dir, '.forge3d-cache'), { recursive: true });

  const opened = harness({
    forgeAPI: { openAssemblyScene: async () => ({ type: 'project', filePath, name: 'bench.forge3d', ...(await openAssemblyProjectFile(filePath)) }) },
  });
  await opened.env.open();
  assert.equal(opened.state.status, 'Opened bench.forge3d (1 part has no cached mesh yet and stays in the file: arm.scad)');
  assert.equal(opened.state.scene.parts.length, 0);

  const saved = harness({
    assemblyScene: { ...opened.state.scene, parts: [...scene(dir).assemblyScene.parts.map((part) => ({ ...part, id: 'peg' }))] },
    assemblyScenePath: filePath,
    forgeAPI: { saveAssemblyProject: ({ doc, meshes, filePath: target }) => saveAssemblyProjectFile({ filePath: target, doc, meshes }) },
  });
  await saved.env.save();
  const after = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  assert.deepEqual(after.parts.map((part) => part.id), ['peg', 'arm']);
  assert.deepEqual(after.parts[1], before.parts[0], 'the unbuilt part is written back unchanged');
});
