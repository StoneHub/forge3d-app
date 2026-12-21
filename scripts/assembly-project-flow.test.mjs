import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import * as THREE from 'three';
import {
  buildAssemblyProjectPart,
  openAssemblyProjectFile,
  saveAssemblyProjectFile,
  viewportPositionsToStl,
} from '../electron/assembly-project-io.mjs';
import {
  buildAssemblyProject,
  computeAssemblyDirtySignature,
  computeProjectDocDirtySignature,
  openAssemblyProject,
  partSourceToProject,
  projectSourceToPart,
  scadTransformToViewport,
  summarizeAssemblyProjectDiff,
} from '../src/forge3d/assembly-project.js';
import {
  createAssemblyGeometryFromDesignGeometry,
  createAssemblyGeometryFromStlBytes,
  createAssemblyPart,
  deserializeAssemblyScene,
  serializeAssemblyScene,
} from '../src/forge3d/assembly.js';
import {
  applyAssemblyPartBuildResult,
  getAssemblyPartRebuildBlockReason,
} from '../src/forge3d/assembly-refresh.js';

// Run the production Assembly project callbacks against the real main-process
// file code, so every user-facing flow is checked without opening a window.
const source = fs.readFileSync(new URL('../src/Forge3D.jsx', import.meta.url), 'utf8');
function callback(name, next) {
  const start = source.indexOf(`  const ${name} = useCallback`);
  const end = source.indexOf(`  const ${next} = useCallback`, start);
  assert.ok(start >= 0 && end > start, `${name} -> ${next}`);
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
        id: 'arm',
        name: 'arm.scad',
        geometry,
        source: { kind: 'scad-file', filePath: partPath },
        transform: { position: [-10, 0, 5], rotation: [0, 30, 0], scale: [1, 1, 1] },
      })],
      unbuiltParts: [],
      selectedPartId: 'arm',
      snap: { enabled: true, translateStepMm: 1, rotateStepDeg: 15 },
    },
  };
}

const DEFAULT_MEASUREMENT = { enabled: false, points: [], distance: null, history: [] };

function harness({
  assemblyScene = { parts: [], unbuiltParts: [] },
  assemblyMeasurement = DEFAULT_MEASUREMENT,
  assemblyScenePath = null,
  isAssemblyDirty = false,
  assemblyAutoRebuild = true,
  savedAssemblySignature = null,
  asyncStateUpdates = false,
  forgeAPI = {},
} = {}) {
  const pendingStateUpdates = [];
  const flushStateUpdates = () => {
    while (pendingStateUpdates.length > 0) {
      pendingStateUpdates.shift()();
    }
  };
  const state = {
    status: null,
    logs: ['earlier output'],
    errors: [],
    activeTab: 'console',
    scene: assemblyScene,
    measurement: assemblyMeasurement,
    scenePath: assemblyScenePath,
    savedSignature: savedAssemblySignature ?? computeAssemblyDirtySignature(assemblyScene, assemblyMeasurement),
    pendingExternal: null,
    rebuilding: {},
    autoRebuildCalls: [],
  };
  const latestAssemblySceneRef = { current: state.scene };
  const latestAssemblyMeasurementRef = { current: state.measurement };
  const latestAssemblyScenePathRef = { current: state.scenePath };
  const latestSavedAssemblySignatureRef = { current: state.savedSignature };
  const assemblyProjectSessionRef = { current: 1 };
  const partBuildTokensRef = { current: new Map() };
  const rebuildStaleAssemblyPartsRef = {
    current: (nextScene) => { state.autoRebuildCalls.push(nextScene); },
  };

  const env = {
    useCallback: (fn) => fn,
    useRef: (initial) => ({ current: initial }),
    assemblyScene,
    assemblyMeasurement,
    assemblyScenePath,
    isAssemblyDirty,
    assemblyAutoRebuild,
    currentFileName: 'bench.scad',
    forgeAPI,
    buildAssemblyProject,
    openAssemblyProject,
    deserializeAssemblyScene,
    computeAssemblyDirtySignature,
    computeProjectDocDirtySignature,
    summarizeAssemblyProjectDiff,
    partSourceToProject,
    projectSourceToPart,
    scadTransformToViewport,
    createAssemblyPart,
    createAssemblyGeometryFromStlBytes,
    applyAssemblyPartBuildResult,
    getAssemblyPartRebuildBlockReason,
    DEFAULT_ASSEMBLY_MEASUREMENT: DEFAULT_MEASUREMENT,
    latestAssemblySceneRef,
    latestAssemblyMeasurementRef,
    latestAssemblyScenePathRef,
    latestSavedAssemblySignatureRef,
    assemblyProjectSessionRef,
    partBuildTokensRef,
    rebuildStaleAssemblyPartsRef,
    setStatusMessage: (message) => { state.status = message; },
    setActiveTab: (tab) => { state.activeTab = tab; },
    setResult: (update) => {
      const next = update({ logs: state.logs, errors: state.errors });
      state.logs = [...(next.logs || [])];
      state.errors = [...(next.errors || [])];
    },
    setAssemblyScenePath: (value) => {
      const apply = () => {
        state.scenePath = value;
        latestAssemblyScenePathRef.current = value;
      };
      if (asyncStateUpdates) pendingStateUpdates.push(apply);
      else apply();
    },
    setSavedAssemblySignature: (value) => {
      const apply = () => {
        state.savedSignature = value;
        latestSavedAssemblySignatureRef.current = value;
      };
      if (asyncStateUpdates) pendingStateUpdates.push(apply);
      else apply();
    },
    setPendingAssemblyExternalSnapshot: (value) => { state.pendingExternal = value; },
    setShowAssemblyExternalDiff() {},
    setRebuildingPartIds: (update) => {
      state.rebuilding = typeof update === 'function' ? update(state.rebuilding) : update;
    },
    replaceAssemblySceneWithoutHistory: (next) => {
      const apply = () => {
        state.scene = next;
        latestAssemblySceneRef.current = next;
      };
      if (asyncStateUpdates) pendingStateUpdates.push(apply);
      else apply();
    },
    updateAssemblyScene: (updater) => {
      const apply = () => {
        const next = typeof updater === 'function' ? updater(state.scene) : updater;
        state.scene = next;
        latestAssemblySceneRef.current = next;
      };
      if (asyncStateUpdates) pendingStateUpdates.push(apply);
      else apply();
    },
    setAssemblyMeasurement: (next) => {
      state.measurement = next;
      latestAssemblyMeasurementRef.current = next;
    },
    setMode() {},
    setSidebarTab() {},
    setSidebarOpen() {},
    queueAssemblyFitView() {},
  };
  const snippet = callback('handleSaveAssemblyScene', 'handleOpenAssemblyScene')
    + callback('handleOpenAssemblyScene', 'cancelActiveBoolean')
    + callback('rebuildAssemblyPart', 'rebuildStaleAssemblyParts')
    + callback('locateAssemblyPartSource', 'handleUpdateAssemblyPartParams')
    + callback('applyExternalAssemblyProject', 'loadAssemblyProjectSnapshot')
    + callback('loadAssemblyProjectSnapshot', 'refreshAssemblyPartStatuses')
    + callback('refreshAssemblyPartStatuses', 'handleSurfacePick')
    + ';globalThis.save = handleSaveAssemblyScene; globalThis.open = handleOpenAssemblyScene; globalThis.rebuild = rebuildAssemblyPart; globalThis.locate = locateAssemblyPartSource; globalThis.loadExternal = loadAssemblyProjectSnapshot; globalThis.refreshStatuses = refreshAssemblyPartStatuses;';
  vm.runInNewContext(snippet, env);
  return { env, state, flushStateUpdates };
}

test('Save writes a .forge3d project (with measurements) and reports it in the Console', async (t) => {
  const dir = tempDir(t);
  const filePath = path.join(dir, 'bench.forge3d');
  const { assemblyScene } = scene(dir);
  const assemblyMeasurement = {
    enabled: false,
    points: [],
    distance: null,
    history: [{
      id: 'm1',
      label: 'arm.scad',
      distance: 10,
      createdAt: 1700000000000,
      points: [
        { position: [0, 0, 0], partId: 'arm' },
        { position: [10, 0, 0], partId: 'arm' },
      ],
    }],
  };
  const { env, state } = harness({
    assemblyScene,
    assemblyMeasurement,
    forgeAPI: { saveAssemblyProject: ({ doc, meshes }) => saveAssemblyProjectFile({ filePath, doc, meshes }) },
  });
  await env.save();
  assert.equal(state.status, 'Saved bench.forge3d');
  assert.deepEqual(state.logs, ['earlier output', 'Saved bench.forge3d']);
  assert.equal(state.scenePath, filePath);
  const doc = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  assert.deepEqual(doc.parts[0].source, { kind: 'scad', path: 'parts/arm.scad' });
  assert.equal(doc.measurements.length, 1);
  assert.equal(doc.measurements[0].distance, 10);

  // Reopening restores the persisted measurements rather than wiping them.
  const opened = harness({
    forgeAPI: { openAssemblyScene: async () => ({ type: 'project', filePath, name: 'bench.forge3d', ...(await openAssemblyProjectFile(filePath)) }) },
  });
  await opened.env.open();
  assert.equal(opened.state.measurement.history.length, 1);
  assert.equal(opened.state.measurement.history[0].distance, 10);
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
  assert.equal(state.scene.parts[0].status, 'missing');
  assert.deepEqual(state.scene.parts[0].transform.position, [-10, 0, 5]);
});

test('Open of a version 1 scene says Save will write a .forge3d project, and rejects invalid v1 scenes safely', async (t) => {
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

  // Unknown version v999 must be rejected without replacing the current scene.
  const bad = harness({
    assemblyScene,
    forgeAPI: { openAssemblyScene: async () => ({ type: 'scene-v1', filePath: path.join(dir, 'bad.json'), name: 'bad.json', content: JSON.stringify({ version: 999, parts: [] }) }) },
  });
  await bad.env.open();
  assert.match(bad.state.status, /Assembly open failed: Unsupported legacy scene version 999/);
  assert.equal(bad.state.scene.parts.length, 1, 'current scene stays intact');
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
    assemblyAutoRebuild: false,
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

test('opening another scene while dirty asks to Save, Discard, or Cancel', async (t) => {
  const dir = tempDir(t);
  const currentPath = path.join(dir, 'current.forge3d');
  const nextPath = path.join(dir, 'next.forge3d');
  const { assemblyScene } = scene(dir);
  await saveAssemblyProjectFile({ filePath: nextPath, ...buildAssemblyProject(assemblyScene) });

  // Cancel keeps the current scene and never calls openAssemblyScene.
  let openCalled = false;
  const cancelled = harness({
    assemblyScene,
    assemblyScenePath: currentPath,
    isAssemblyDirty: true,
    forgeAPI: {
      confirmAssemblyDiscard: async () => 'cancel',
      openAssemblyScene: async () => { openCalled = true; return null; },
    },
  });
  await cancelled.env.open();
  assert.equal(openCalled, false);

  // Save persists current scene before opening the next one.
  let savedCurrent = false;
  const saveFirst = harness({
    assemblyScene,
    assemblyScenePath: currentPath,
    isAssemblyDirty: true,
    forgeAPI: {
      confirmAssemblyDiscard: async () => 'save',
      saveAssemblyProject: async ({ doc, meshes }) => {
        savedCurrent = true;
        return saveAssemblyProjectFile({ filePath: currentPath, doc, meshes });
      },
      openAssemblyScene: async () => ({ type: 'project', filePath: nextPath, name: 'next.forge3d', ...(await openAssemblyProjectFile(nextPath)) }),
    },
  });
  await saveFirst.env.open();
  assert.equal(savedCurrent, true);
  assert.equal(saveFirst.state.scenePath, nextPath);
});

test('live .forge3d watching reloads cleanly when clean, asks with a diff when dirty, and refuses invalid edits', async (t) => {
  const dir = tempDir(t);
  const filePath = path.join(dir, 'live.forge3d');
  const { assemblyScene } = scene(dir);
  await saveAssemblyProjectFile({ filePath, ...buildAssemblyProject(assemblyScene) });
  const initialOpened = await openAssemblyProjectFile(filePath);
  const initial = openAssemblyProject(initialOpened);

  // Agent moves the part in .forge3d on disk.
  const edited = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  edited.parts[0].transform.position = [42, 0, 0];
  fs.writeFileSync(filePath, `${JSON.stringify(edited, null, 2)}\n`);

  // Clean app reloads live and triggers auto-rebuild check.
  const cleanFlow = harness({
    assemblyScene: initial.scene,
    assemblyMeasurement: initial.measurement,
    assemblyScenePath: filePath,
    forgeAPI: {
      readAssemblyProject: async (p) => ({ type: 'project', filePath: p, name: 'live.forge3d', ...(await openAssemblyProjectFile(p)) }),
    },
  });
  const cleanResult = await cleanFlow.env.loadExternal(filePath);
  assert.equal(cleanResult.applied, true);
  assert.equal(cleanFlow.state.scene.parts[0].transform.position[0], 42);
  assert.equal(cleanFlow.state.autoRebuildCalls.length, 1);

  // Dirty app keeps local edits and populates conflict banner with diff summary.
  const locallyMoved = {
    ...initial.scene,
    parts: [{ ...initial.scene.parts[0], transform: { ...initial.scene.parts[0].transform, position: [-99, 0, 0] } }],
  };
  const dirtyFlow = harness({
    assemblyScene: locallyMoved,
    assemblyMeasurement: initial.measurement,
    assemblyScenePath: filePath,
    savedAssemblySignature: computeAssemblyDirtySignature(initial.scene, initial.measurement),
    forgeAPI: {
      readAssemblyProject: async (p) => ({ type: 'project', filePath: p, name: 'live.forge3d', ...(await openAssemblyProjectFile(p)) }),
    },
  });
  const dirtyResult = await dirtyFlow.env.loadExternal(filePath);
  assert.equal(dirtyResult.skipped, true);
  assert.equal(dirtyResult.reason, 'dirty');
  assert.match(dirtyFlow.state.pendingExternal.diffSummary, /1 moved/);
  assert.equal(dirtyFlow.state.scene.parts[0].transform.position[0], -99, 'local move kept until user chooses');

  // Invalid JSON on disk reports error to Problems and leaves scene untouched.
  fs.writeFileSync(filePath, '{ broken json');
  const invalidResult = await dirtyFlow.env.loadExternal(filePath);
  assert.ok(invalidResult.error);
  assert.equal(dirtyFlow.state.activeTab, 'errors');
  assert.equal(dirtyFlow.state.scene.parts[0].transform.position[0], -99);
});

test('per-part rebuild preserves transforms, guards failures & late results, and Locate relinks missing sources', async (t) => {
  const dir = tempDir(t);
  const { assemblyScene, partPath } = scene(dir);
  const newStl = viewportPositionsToStl(
    createAssemblyGeometryFromDesignGeometry(new THREE.BoxGeometry(30, 10, 6).toNonIndexed()).getAttribute('position').array,
  );

  // Failed rebuild keeps last-good geometry untouched and logs to Problems.
  const originalGeometry = assemblyScene.parts[0].geometry;
  const failedFlow = harness({
    assemblyScene,
    assemblyScenePath: path.join(dir, 'bench.forge3d'),
    forgeAPI: {
      buildAssemblyPart: async () => ({ ok: false, status: 'failed', error: 'Syntax error on line 1' }),
    },
  });
  const failRes = await failedFlow.env.rebuild('arm');
  assert.equal(failRes.ok, false);
  assert.equal(failedFlow.state.scene.parts[0].geometry, originalGeometry, 'last-good geometry preserved');
  assert.equal(failedFlow.state.scene.parts[0].status, 'failed');
  assert.equal(failedFlow.state.activeTab, 'errors');

  // Out-of-order late rebuild result is discarded if a newer rebuild wins first.
  const resolvers = [];
  const raceFlow = harness({
    assemblyScene,
    assemblyScenePath: path.join(dir, 'bench.forge3d'),
    forgeAPI: {
      buildAssemblyPart: () => new Promise((resolve) => resolvers.push(resolve)),
    },
  });
  const first = raceFlow.env.rebuild('arm');
  const second = raceFlow.env.rebuild('arm');
  resolvers[1]({ ok: true, stl: Array.from(newStl), build: { lastGood: 'b'.repeat(64) } });
  assert.equal((await second).ok, true);
  resolvers[0]({ ok: true, stl: Array.from(newStl), build: { lastGood: 'a'.repeat(64) } });
  assert.equal((await first).reason, 'stale-build');
  assert.equal(raceFlow.state.scene.parts[0].build.lastGood, 'b'.repeat(64));
  assert.deepEqual(raceFlow.state.scene.parts[0].transform.position, [-10, 0, 5], 'placement preserved');

  // Locate relinks a missing source without changing transform and rebuilds it.
  const movedPath = path.join(dir, 'parts', 'arm-relinked.scad');
  fs.writeFileSync(movedPath, 'cube([30, 10, 6]);\n');
  const missingScene = {
    ...assemblyScene,
    parts: [{ ...assemblyScene.parts[0], status: 'missing', statusDetail: 'Missing source' }],
  };
  const locateFlow = harness({
    assemblyScene: missingScene,
    assemblyScenePath: path.join(dir, 'bench.forge3d'),
    forgeAPI: {
      locateAssemblyPartSource: async () => ({ filePath: movedPath, name: 'arm-relinked.scad' }),
      buildAssemblyPart: async ({ part }) => {
        const res = await buildAssemblyProjectPart({
          part,
          projectDir: dir,
          renderScad: async () => ({ stlBuffer: newStl, dependencies: [movedPath], stdout: '', stderr: '' }),
        });
        return { ...res, stl: Array.from(res.stlBuffer) };
      },
    },
  });
  await locateFlow.env.locate('arm');
  assert.equal(locateFlow.state.scene.parts[0].source.filePath, movedPath);
  assert.equal(locateFlow.state.scene.parts[0].status, 'current');
  assert.deepEqual(locateFlow.state.scene.parts[0].transform.position, [-10, 0, 5], 'Locate preserves placement');
  assert.notEqual(partPath, movedPath);

  // Building an unbuilt part (e.g. fresh clone or agent-added part) promotes it into parts.
  const unbuiltScene = {
    parts: [],
    unbuiltParts: [{
      id: 'new-part',
      name: 'New Part',
      source: { kind: 'scad', path: movedPath, params: { width: 40 } },
      transform: { position: [10, 3, 5], rotation: [0, 0, 0], scale: [1, 1, 1] },
      visible: true,
      locked: false,
      status: 'stale',
    }],
    selectedPartId: null,
    snap: { enabled: true, translateStepMm: 1, rotateStepDeg: 15 },
  };
  const promoteFlow = harness({
    assemblyScene: unbuiltScene,
    assemblyScenePath: path.join(dir, 'bench.forge3d'),
    forgeAPI: {
      buildAssemblyPart: async () => ({ ok: true, stl: Array.from(newStl), build: { lastGood: 'c'.repeat(64) } }),
    },
  });
  const promotedRes = await promoteFlow.env.rebuild('new-part');
  assert.equal(promotedRes.ok, true);
  assert.equal(promoteFlow.state.scene.unbuiltParts.length, 0);
  assert.equal(promoteFlow.state.scene.parts.length, 1);
  assert.equal(promoteFlow.state.scene.parts[0].id, 'new-part');
  assert.equal(promoteFlow.state.scene.parts[0].status, 'current');
  assert.deepEqual(promoteFlow.state.scene.parts[0].transform.position, [10, 5, -3], 'Z-up transform converted to viewport');
});

test('React 18 deferred state updates still trigger auto-rebuild, status messages, and Locate relink rebuilds', async (t) => {
  const dir = tempDir(t);
  const { assemblyScene } = scene(dir);
  const newStl = viewportPositionsToStl(
    createAssemblyGeometryFromDesignGeometry(new THREE.BoxGeometry(24, 8, 6).toNonIndexed()).getAttribute('position').array,
  );
  const rebuiltParts = [];

  // 1. refreshAssemblyPartStatuses must auto-rebuild newly stale parts even when
  //    setAssemblyHistory queues its updater asynchronously (React 18 batching).
  const autoFlow = harness({
    assemblyScene,
    assemblyScenePath: path.join(dir, 'bench.forge3d'),
    assemblyAutoRebuild: true,
    asyncStateUpdates: true,
    forgeAPI: {
      checkAssemblyPartStatuses: async () => ({
        partStatuses: { arm: { status: 'stale', reason: 'Source changed: parts/arm.scad', changedPaths: ['parts/arm.scad'] } },
      }),
      buildAssemblyPart: async ({ part }) => {
        rebuiltParts.push(part.source.path);
        return { ok: true, stl: Array.from(newStl), build: { lastGood: 'd'.repeat(64) } };
      },
    },
  });
  await autoFlow.env.refreshStatuses();
  autoFlow.flushStateUpdates();
  assert.equal(rebuiltParts.length, 1, 'auto-rebuild triggered despite deferred state updater');
  assert.equal(autoFlow.state.scene.parts[0].status, 'current');

  // 2. Manual rebuildAssemblyPart returns { ok: true }, updates status message, and clears prior part errors before React flushes.
  autoFlow.state.errors.push('arm.scad: Syntax error on line 1');
  const manualRes = await autoFlow.env.rebuild('arm');
  assert.equal(manualRes.ok, true);
  assert.match(autoFlow.state.status, /Rebuilt arm\.scad; placement preserved/);
  assert.deepEqual(autoFlow.state.errors, [], 'successful rebuild clears prior error for that part');
  autoFlow.flushStateUpdates();

  // 3. Locate relinks a missing source and immediately rebuilds against the NEW path (not the old missing one).
  const movedPath = path.join(dir, 'parts', 'arm-relocated.scad');
  fs.writeFileSync(movedPath, 'cube([24, 8, 6]);\n');
  const seenBuildPaths = [];
  const locateFlow = harness({
    assemblyScene: {
      ...assemblyScene,
      parts: [{ ...assemblyScene.parts[0], status: 'missing', statusDetail: 'Missing source' }],
    },
    assemblyScenePath: path.join(dir, 'bench.forge3d'),
    asyncStateUpdates: true,
    forgeAPI: {
      locateAssemblyPartSource: async () => ({ filePath: movedPath, name: 'arm-relocated.scad' }),
      buildAssemblyPart: async ({ part }) => {
        seenBuildPaths.push(part.source.path);
        return { ok: true, stl: Array.from(newStl), build: { lastGood: 'e'.repeat(64) } };
      },
    },
  });
  await locateFlow.env.locate('arm');
  locateFlow.flushStateUpdates();
  assert.deepEqual(seenBuildPaths, [movedPath], 'Locate must rebuild the newly linked path immediately');
  assert.equal(locateFlow.state.scene.parts[0].source.filePath, movedPath);
  assert.equal(locateFlow.state.scene.parts[0].status, 'current');
});
