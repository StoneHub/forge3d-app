import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import vm from 'node:vm';
import * as THREE from 'three';
import { createAssemblyGeometryFromDesignGeometry, createAssemblyPart, getAssemblyPartWorldBox } from '../src/forge3d/assembly.js';
import {
  applyAssemblyBooleanResult,
  createAssemblyBooleanIntent,
  createBooleanError,
  createDerivedBooleanPart,
  formatBooleanDiagnosticReport,
} from '../src/forge3d/assembly-boolean.js';
import { buildAssemblyProject, openAssemblyProject } from '../src/forge3d/assembly-project.js';
import { viewportTransformToScad } from '../src/forge3d/assembly-transform.js';
import { createHoleTool } from '../src/forge3d/surface-hole.js';
import { openAssemblyProjectFile, saveAssemblyProjectFile, viewportPositionsToStl } from '../electron/assembly-project-io.mjs';
import {
  buildBooleanScad,
  countStlTriangles,
  createOpenScadBooleanAdapter,
  formatBooleanFailure,
} from '../electron/assembly-boolean-openscad.mjs';
import { resolveOpenScadLaunch } from '../electron/openscad-bin.mjs';

const execFileAsync = promisify(execFile);
const installedOpenScad = resolveOpenScadLaunch();

function close(actual, expected, message, tolerance = 1e-3) {
  assert.equal(actual.length, expected.length, message);
  actual.forEach((value, index) => {
    assert.ok(
      Math.abs(value - expected[index]) <= tolerance,
      `${message}: [${index}] ${value} vs ${expected[index]}`,
    );
  });
}

function meshVolume(geometry) {
  const prepared = geometry.index ? geometry.toNonIndexed() : geometry;
  const positions = prepared.getAttribute('position');
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  let total = 0;
  for (let i = 0; i < positions.count; i += 3) {
    total += a.fromBufferAttribute(positions, i)
      .dot(b.fromBufferAttribute(positions, i + 1).cross(c.fromBufferAttribute(positions, i + 2))) / 6;
  }
  if (prepared !== geometry) prepared.dispose();
  return Math.abs(total);
}

function boxRange(part) {
  const box = getAssemblyPartWorldBox(part);
  return [box.min.x, box.max.x, box.min.y, box.max.y, box.min.z, box.max.z];
}

function makeBoxPart({ id, name, size = [10, 10, 10], source, transform, metadata }) {
  // Build in OpenSCAD Z-up then convert to viewport Y-up, matching real parts.
  const design = new THREE.BoxGeometry(...size).toNonIndexed();
  return createAssemblyPart({
    id,
    name: name || id,
    source: source || { kind: 'scad-file', filePath: `/work/${id}.scad` },
    geometry: createAssemblyGeometryFromDesignGeometry(design),
    transform,
    metadata,
  });
}

async function tempDir(t, prefix = 'forge3d-boolean-test-') {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

function makeRealOpenScadAdapter() {
  return createOpenScadBooleanAdapter({
    createWorkDir: () => fs.mkdtemp(path.join(os.tmpdir(), 'forge3d-native-bool-')),
    renderInput: async (inputPath, outputPath, { cwd }) => {
      try {
        const { stdout, stderr } = await execFileAsync(
          installedOpenScad.command,
          [...installedOpenScad.argsPrefix, '-o', outputPath, inputPath],
          { cwd, encoding: 'utf8' },
        );
        return {
          stlBuffer: await fs.readFile(outputPath),
          stdout,
          stderr,
          command: `${installedOpenScad.command} -o ${outputPath} ${inputPath}`,
        };
      } catch (err) {
        const wrapped = new Error(`OpenSCAD exited with code ${err.code}.`);
        wrapped.code = typeof err.code === 'number' ? err.code : 1;
        wrapped.stdout = err.stdout || '';
        wrapped.stderr = err.stderr || '';
        throw wrapped;
      }
    },
  });
}

// ── Unit tests: intent, ordering, provenance, diagnostics ───────────────────

test('boolean intent preserves operand order, shared Z-up transforms, and project source provenance', () => {
  const base = makeBoxPart({
    id: 'arm',
    name: 'Arm',
    source: { kind: 'active-render', filePath: '/proj/parts/arm.scad' },
    transform: { position: [10, 5, -3], rotation: [0, 90, 0], scale: [2, 3, 4] },
  });
  const cutter = makeBoxPart({
    id: 'peg',
    name: 'Peg',
    source: { kind: 'stl-file', filePath: '/proj/shared/peg.stl' },
    transform: { position: [2, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
  });
  const third = makeBoxPart({
    id: 'slot',
    name: 'Slot',
    source: { kind: 'mcp-openscad', code: 'cube(4);' },
  });

  const forward = createAssemblyBooleanIntent({ operation: 'subtract', operands: [base, cutter, third] });
  const reversed = createAssemblyBooleanIntent({ operation: 'subtract', operands: [cutter, base] });

  assert.deepEqual(forward.operands.map((op) => op.id), ['arm', 'peg', 'slot']);
  assert.deepEqual(reversed.operands.map((op) => op.id), ['peg', 'arm']);
  assert.deepEqual(forward.operands[0].transform, viewportTransformToScad(base.transform));
  assert.deepEqual(forward.operands[0].source, { kind: 'scad', path: '/proj/parts/arm.scad', origin: 'design' });
  assert.deepEqual(forward.operands[1].source, { kind: 'stl', path: '/proj/shared/peg.stl' });
  assert.deepEqual(forward.operands[2].source, { kind: 'inline-scad', code: 'cube(4);', origin: 'mcp' });

  // Indexed geometries are safely converted to non-indexed triangles without mutating the part.
  const indexedBox = new THREE.BoxGeometry(4, 4, 4);
  assert.ok(indexedBox.index);
  const indexedPart = createAssemblyPart({ id: 'idx', name: 'Indexed', geometry: indexedBox });
  const intent = createAssemblyBooleanIntent({ operation: 'union', operands: [indexedPart, cutter] });
  assert.equal(intent.operands[0].positions.length, 36 * 3);
  assert.ok(indexedPart.geometry.index, 'source geometry stays untouched');
});

test('boolean intent rejects invalid operations, duplicate operands, missing geometry, and zero scale', () => {
  const a = makeBoxPart({ id: 'a', name: 'A' });
  const b = makeBoxPart({ id: 'b', name: 'B' });
  assert.throws(() => createAssemblyBooleanIntent({ operation: 'xor', operands: [a, b] }), /Unsupported boolean operation/);
  assert.throws(() => createAssemblyBooleanIntent({ operation: 'union', operands: [a] }), /at least two parts/);
  assert.throws(() => createAssemblyBooleanIntent({ operation: 'subtract', operands: [a, a] }), /more than once/);
  assert.throws(
    () => createAssemblyBooleanIntent({
      operation: 'union',
      operands: [makeBoxPart({ id: 'flat', name: 'Flat', transform: { scale: [1, 0, 1] } }), b],
    }),
    /zero scale axis/,
  );
  assert.throws(
    () => createAssemblyBooleanIntent({
      operation: 'union',
      operands: [{ id: 'empty', name: 'Empty', geometry: new THREE.BufferGeometry() }, b],
    }),
    /no triangle geometry/,
  );
});

test('buildBooleanScad emits authoritative operand order, OpenSCAD operator, and sanitized provenance comments', () => {
  const scad = buildBooleanScad({
    operation: 'subtract',
    operands: [
      {
        id: 'base-1',
        name: 'Base\nInjected()',
        source: { kind: 'scad', path: 'parts/base.scad' },
        transform: { position: [10, 3, 5], rotation: [0, 0, 90], scale: [1, 2, 1] },
      },
      {
        id: 'tool-2',
        name: 'Cutter',
        source: { kind: 'hole' },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
      },
    ],
    operandFiles: ['operand-0.stl', 'operand-1.stl'],
  });

  assert.match(scad, /^difference\(\) \{/m);
  assert.doesNotMatch(scad, /^Injected\(\)/m, 'newlines in names cannot break out of comments');
  const firstImport = scad.indexOf('import("operand-0.stl");');
  const secondImport = scad.indexOf('import("operand-1.stl");');
  assert.ok(firstImport > 0 && secondImport > firstImport, 'operand 0 precedes operand 1');
  assert.match(scad, /translate\(\[10, 3, 5\]\)\s+rotate\(\[0, 0, 90\]\)\s+scale\(\[1, 2, 1\]\)\s+import\("operand-0\.stl"\);/);
  assert.match(scad, /source: scad:parts\/base\.scad/);
  assert.match(scad, /source: hole/);
});

test('OpenSCAD boolean adapter stages scratch STLs, cleans up on success and failure, and rewrites diagnostics', async (t) => {
  const root = await tempDir(t);
  const originalScad = path.join(root, 'arm.scad');
  await fs.writeFile(originalScad, 'cube([10, 10, 10]);\n');
  const a = makeBoxPart({ id: 'arm', name: 'Arm', source: { kind: 'scad-file', filePath: originalScad } });
  const b = makeBoxPart({ id: 'peg', name: 'Peg', transform: { position: [4, 0, 0] } });
  const intent = createAssemblyBooleanIntent({ operation: 'subtract', operands: [a, b] });

  // 1. Success path with OpenSCAD warning: staging dir removed, original .scad untouched, warning rewritten.
  const seenDirs = [];
  const validStl = viewportPositionsToStl(a.geometry.getAttribute('position').array);
  const okAdapter = createOpenScadBooleanAdapter({
    createWorkDir: async () => {
      const dir = await fs.mkdtemp(path.join(root, 'stage-ok-'));
      seenDirs.push(dir);
      return dir;
    },
    renderInput: async (scadPath, outputPath, options) => {
      assert.equal(options.cwd, path.dirname(scadPath));
      assert.equal(options.emitProgress, false);
      assert.equal(await fs.stat(path.join(options.cwd, 'operand-0.stl')).then((s) => s.size > 84), true);
      assert.equal(await fs.stat(path.join(options.cwd, 'operand-1.stl')).then((s) => s.size > 84), true);
      const generatedScad = await fs.readFile(scadPath, 'utf8');
      assert.match(generatedScad, /difference\(\)/);
      return {
        stlBuffer: validStl,
        stdout: '',
        stderr: `WARNING: Object in operand-0.stl may not be a valid 2-manifold in ${scadPath}\n`,
        command: 'openscad -o result.stl boolean.scad',
      };
    },
  });

  const okResult = await okAdapter.run(intent);
  assert.equal(okResult.ok, true);
  assert.equal(okResult.engine, 'openscad');
  assert.equal(okResult.triangleCount, 12);
  assert.equal(okResult.warnings.length, 1);
  assert.match(okResult.warnings[0], /"Arm"/);
  assert.doesNotMatch(okResult.warnings[0], /operand-0\.stl|boolean\.scad/);
  assert.equal(await fs.readFile(originalScad, 'utf8'), 'cube([10, 10, 10]);\n');
  await assert.rejects(fs.access(seenDirs[0]), { code: 'ENOENT' });

  // 2. Failure path: empty top-level object turns into clear diagnostic and cleans staging dir.
  const failAdapter = createOpenScadBooleanAdapter({
    createWorkDir: async () => {
      const dir = await fs.mkdtemp(path.join(root, 'stage-fail-'));
      seenDirs.push(dir);
      return dir;
    },
    renderInput: async () => {
      const err = new Error('OpenSCAD exited with code 1.');
      err.code = 1;
      err.stderr = 'Current top level object is empty.\n';
      throw err;
    },
  });

  await assert.rejects(
    failAdapter.run(createAssemblyBooleanIntent({ operation: 'intersect', operands: [a, b] })),
    (err) => {
      assert.match(err.forgeMessage, /Boolean intersect produced empty geometry\. Make sure the selected parts overlap\./);
      assert.equal(err.diagnostics.exitCode, 1);
      return true;
    },
  );
  await assert.rejects(fs.access(seenDirs[1]), { code: 'ENOENT' });

  // 3. Zero-triangle STL even on exit 0 fails explicitly.
  const emptyStlAdapter = createOpenScadBooleanAdapter({
    createWorkDir: () => fs.mkdtemp(path.join(root, 'stage-empty-')),
    renderInput: async () => ({ stlBuffer: Buffer.from('solid OpenSCAD_Model\nendsolid OpenSCAD_Model\n'), stdout: '', stderr: '' }),
  });
  await assert.rejects(emptyStlAdapter.run(intent), /produced empty geometry/);
  assert.equal(countStlTriangles(Buffer.from('solid x\nendsolid x\n')), 0);
  assert.equal(countStlTriangles(validStl), 12);
  assert.match(formatBooleanFailure(Object.assign(new Error('cancelled'), { cancelled: true }), { operation: 'union' }), /Boolean union cancelled/);

  // 4. Dev failure wrapper retention (#83): keeps boolean.scad on non-cancelled failure,
  //    still cleans on success and cancellation, and formats structured copy report.
  const retainedDirs = [];
  const devAdapter = createOpenScadBooleanAdapter({
    preserveFailedWrapper: true,
    createWorkDir: async () => {
      const dir = await fs.mkdtemp(path.join(root, 'stage-dev-'));
      retainedDirs.push(dir);
      return dir;
    },
    renderInput: async (_scadPath, _outputPath, options) => {
      if (options.requestId === 'ok') return { stlBuffer: validStl, stdout: '', stderr: '' };
      const err = new Error('OpenSCAD exited with code 1.');
      err.code = 1;
      err.stderr = 'Current top level object is empty.\n';
      if (options.requestId === 'cancel') err.cancelled = true;
      throw err;
    },
  });

  await devAdapter.run(intent, { requestId: 'ok' });
  await assert.rejects(fs.access(retainedDirs[0]), { code: 'ENOENT' }, 'success always cleans staging dir');

  let devErr;
  await assert.rejects(devAdapter.run(intent, { requestId: 'fail' }), (err) => { devErr = err; return true; });
  assert.equal(devErr.diagnostics.wrapperPath, path.join(retainedDirs[1], 'boolean.scad'));
  const keptScad = await fs.readFile(devErr.diagnostics.wrapperPath, 'utf8');
  assert.match(keptScad, /difference\(\) \{/);
  const reportText = formatBooleanDiagnosticReport({
    operation: 'subtract',
    operands: [a, b],
    message: devErr.forgeMessage,
    diagnostics: devErr.diagnostics,
  });
  assert.match(reportText, /Operation: subtract/);
  assert.match(reportText, /Operands: Arm, Peg/);
  assert.match(reportText, /Boolean wrapper:/);
  const wrappedError = createBooleanError({ error: devErr.forgeMessage, diagnostics: devErr.diagnostics }, 'subtract', { operands: [a, b] });
  assert.equal(wrappedError.wrapperPath, devErr.diagnostics.wrapperPath);
  assert.equal(wrappedError.failureRecord.copyText, reportText);

  let cancelErr;
  await assert.rejects(devAdapter.run(intent, { requestId: 'cancel' }), (err) => { cancelErr = err; return true; });
  assert.equal(cancelErr.diagnostics.wrapperPath, null);
  await assert.rejects(fs.access(retainedDirs[2]), { code: 'ENOENT' }, 'cancelled run cleans staging dir');
});

test('derived boolean results stay derived and round-trip cleanly through .forge3d with provenance', async (t) => {
  const dir = await tempDir(t);
  const scadPath = path.join(dir, 'block.scad');
  await fs.writeFile(scadPath, 'cube([20, 10, 10]);\n');
  const base = makeBoxPart({ id: 'base', name: 'Block', source: { kind: 'scad-file', filePath: scadPath } });
  const tool = makeBoxPart({ id: 'tool', name: 'Cutter', source: { kind: 'stl-file', filePath: path.join(dir, 'tool.stl') } });
  const intent = createAssemblyBooleanIntent({ operation: 'subtract', operands: [base, tool] });
  const fakeStl = viewportPositionsToStl(base.geometry.getAttribute('position').array);
  const derived = createDerivedBooleanPart({ intent, result: { ok: true, engine: 'openscad', stl: fakeStl } });

  assert.equal(derived.source.kind, 'derived');
  assert.equal(derived.source.filePath, null);
  assert.deepEqual(derived.metadata.derivedFrom, ['base', 'tool']);
  assert.equal(derived.metadata.operation, 'subtract');
  assert.equal(derived.metadata.provenance.engine, 'openscad');
  assert.deepEqual(derived.metadata.provenance.operands.map((op) => op.id), ['base', 'tool']);

  const nextScene = applyAssemblyBooleanResult(
    { parts: [base, tool], selectedPartId: 'base', snap: { enabled: true, translateStepMm: 1, rotateStepDeg: 15 } },
    { derivedPart: derived, operandIds: ['base', 'tool'] },
  );
  assert.equal(nextScene.parts[0].visible, false);
  assert.equal(nextScene.parts[1].visible, false);
  assert.equal(nextScene.selectedPartId, derived.id);

  const projectPath = path.join(dir, 'assembly.forge3d');
  await saveAssemblyProjectFile({ filePath: projectPath, ...buildAssemblyProject(nextScene) });
  const diskDoc = JSON.parse(await fs.readFile(projectPath, 'utf8'));
  const savedDerived = diskDoc.parts.find((part) => part.id === derived.id);
  assert.deepEqual(savedDerived.source, { kind: 'derived', operation: 'subtract', operands: ['base', 'tool'] });
  assert.ok(savedDerived.build?.lastGood, 'cached mesh stored in .forge3d-cache, not inline in .forge3d');

  const reopened = openAssemblyProject(await openAssemblyProjectFile(projectPath));
  const reopenedDerived = reopened.scene.parts.find((part) => part.id === derived.id);
  assert.equal(reopenedDerived.source.kind, 'derived');
  assert.deepEqual(reopenedDerived.metadata, { derivedFrom: ['base', 'tool'], operation: 'subtract' });
});

// ── UI flow test: Forge3D.jsx callbacks without visible Electron window ─────

const forgeSource = fsSync.readFileSync(new URL('../src/Forge3D.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
function extractCallback(name, next) {
  const start = forgeSource.indexOf(`  const ${name} = useCallback`);
  const end = forgeSource.indexOf(`  const ${next} = useCallback`, start);
  assert.ok(start >= 0 && end > start, `extract ${name}..${next}`);
  return forgeSource.slice(start, end);
}

function makeUiBooleanHarness({ parts, selectedPartId, booleanOperandId, holePick = null, holeDiameter = 4, forgeAPI }) {
  const state = {
    scene: { parts, selectedPartId, snap: { enabled: true, translateStepMm: 1, rotateStepDeg: 15 } },
    status: null,
    activeTab: 'console',
    result: { objects: [], logs: [], errors: [], warnings: [], variables: {} },
    booleanState: { running: false, operation: null },
    holeTool: Boolean(holePick),
    holePick,
    holeError: '',
    fitCount: 0,
  };
  const latestAssemblySceneRef = { current: state.scene };
  const target = parts.find((p) => p.id === holePick?.partId) || null;
  const holePreview = target && holePick ? createHoleTool(target, holePick, holeDiameter) : null;

  const env = {
    useCallback: (fn) => fn,
    forgeAPI,
    createAssemblyBooleanIntent,
    createDerivedBooleanPart,
    createBooleanError,
    applyAssemblyBooleanResult,
    createAssemblyPart,
    booleanRequestIdRef: { current: 0 },
    activeBooleanRequestIdRef: { current: null },
    latestAssemblySceneRef,
    assemblyScene: state.scene,
    selectedAssemblyPart: parts.find((p) => p.id === selectedPartId) || null,
    booleanOperandId,
    booleanBusy: false,
    holePreview,
    holeTarget: target,
    holeDiameter,
    holePick,
    setAssemblyBooleanState: (next) => { state.booleanState = next; },
    setStatusMessage: (msg) => { state.status = msg; },
    setActiveTab: (tab) => { state.activeTab = tab; },
    setHoleTool: (v) => { state.holeTool = v; },
    setHolePick: (v) => { state.holePick = v; },
    setHoleError: (v) => { state.holeError = v; },
    queueAssemblyFitView: () => { state.fitCount += 1; },
    setResult: (update) => {
      const next = typeof update === 'function' ? update(state.result) : update;
      state.result = {
        ...next,
        errors: [...(next.errors || [])],
        warnings: [...(next.warnings || [])],
        logs: [...(next.logs || [])],
      };
    },
    updateAssemblyScene: (updater) => {
      state.scene = typeof updater === 'function' ? updater(state.scene) : updater;
      latestAssemblySceneRef.current = state.scene;
    },
  };

  const applyHoleStart = forgeSource.indexOf('  const handleApplyHole = useCallback');
  const applyHoleEnd = forgeSource.indexOf('  useEffect(() => () => {\n    cancelActiveBoolean();', applyHoleStart);
  assert.ok(applyHoleStart >= 0 && applyHoleEnd > applyHoleStart, 'extract handleApplyHole');

  vm.runInNewContext(
    extractCallback('cancelActiveBoolean', 'runAssemblyBooleanOperation')
      + extractCallback('runAssemblyBooleanOperation', 'handleRunBooleanOperation')
      + extractCallback('handleRunBooleanOperation', 'rebuildAssemblyPart')
      + extractCallback('handleSurfacePick', 'handleApplyHole')
      + forgeSource.slice(applyHoleStart, applyHoleEnd)
      + ';globalThis.runBoolean = handleRunBooleanOperation; globalThis.applyHole = handleApplyHole; globalThis.cancel = cancelActiveBoolean;',
    env,
  );
  return { env, state, latestAssemblySceneRef };
}

test('Forge3D UI boolean and hole flows delegate intent via forgeAPI and preserve scene usability on failure', async () => {
  const a = makeBoxPart({ id: 'a', name: 'Block', size: [20, 20, 10] });
  const b = makeBoxPart({ id: 'b', name: 'Boss', size: [8, 8, 12], transform: { position: [5, 0, 0] } });
  const fakeStl = Array.from(viewportPositionsToStl(a.geometry.getAttribute('position').array));
  const calls = [];

  // Success path: UI sends backend-agnostic intent and commits derived part.
  const ok = makeUiBooleanHarness({
    parts: [a, b],
    selectedPartId: 'a',
    booleanOperandId: 'b',
    forgeAPI: {
      runAssemblyBoolean: async (payload) => {
        calls.push(payload);
        return { ok: true, engine: 'openscad', stl: fakeStl, warnings: ['WARNING: check manifold'] };
      },
      cancelAssemblyBoolean: async () => ({ cancelled: true }),
    },
  });
  await ok.env.runBoolean('subtract');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].operation, 'subtract');
  assert.deepEqual(Array.from(calls[0].operands, (op) => op.id), ['a', 'b']);
  assert.equal(ok.state.scene.parts.length, 3);
  assert.equal(ok.state.scene.parts[0].visible, false);
  assert.equal(ok.state.scene.parts[1].visible, false);
  assert.equal(ok.state.scene.parts[2].source.kind, 'derived');
  assert.deepEqual([...ok.state.scene.parts[2].metadata.derivedFrom], ['a', 'b']);
  assert.deepEqual([...ok.state.result.warnings], ['WARNING: check manifold']);
  assert.equal(ok.state.booleanState.running, false);

  // Stale operand guard: if an operand changes while native OpenSCAD runs, do not commit stale geometry.
  let mutateDuringRun = null;
  const stale = makeUiBooleanHarness({
    parts: [a, b],
    selectedPartId: 'a',
    booleanOperandId: 'b',
    forgeAPI: {
      runAssemblyBoolean: async () => {
        mutateDuringRun();
        return { ok: true, engine: 'openscad', stl: fakeStl, warnings: [] };
      },
      cancelAssemblyBoolean: async () => ({ cancelled: true }),
    },
  });
  mutateDuringRun = () => {
    stale.latestAssemblySceneRef.current = {
      ...stale.state.scene,
      parts: [{ ...a, transform: { position: [99, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } }, b],
    };
  };
  await stale.env.runBoolean('union');
  assert.equal(stale.state.scene.parts.length, 2);
  assert.equal(stale.state.activeTab, 'errors');
  assert.match(stale.state.result.errors[0], /operand changed during the boolean operation/);

  // Failure path: scene remains untouched and error routes to Problems tab.
  const fail = makeUiBooleanHarness({
    parts: [a, b],
    selectedPartId: 'a',
    booleanOperandId: 'b',
    forgeAPI: {
      runAssemblyBoolean: async () => ({
        ok: false,
        error: 'Boolean intersect produced empty geometry. Make sure the selected parts overlap.',
        diagnostics: { warnings: [] },
      }),
      cancelAssemblyBoolean: async () => ({ cancelled: true }),
    },
  });
  await fail.env.runBoolean('intersect');
  assert.equal(fail.state.scene.parts.length, 2);
  assert.equal(fail.state.scene.parts[0].visible, true);
  assert.equal(fail.state.scene.parts[1].visible, true);
  assert.equal(fail.state.activeTab, 'errors');
  assert.match(fail.state.result.errors[0], /Make sure the selected parts overlap/);
  assert.equal(fail.state.booleanState.running, false);

  // Hole path: creates hidden cutter + derived result through the same native bridge.
  const holeCalls = [];
  const hole = makeUiBooleanHarness({
    parts: [a],
    selectedPartId: 'a',
    booleanOperandId: null,
    holePick: { partId: 'a', position: [0, 5, 0], normal: [0, 1, 0] },
    holeDiameter: 4,
    forgeAPI: {
      runAssemblyBoolean: async (payload) => {
        holeCalls.push(payload);
        return { ok: true, engine: 'openscad', stl: fakeStl, warnings: [] };
      },
      cancelAssemblyBoolean: async () => ({ cancelled: true }),
    },
  });
  await hole.env.applyHole();
  assert.equal(holeCalls.length, 1);
  assert.equal(holeCalls[0].operation, 'subtract');
  assert.equal(hole.state.scene.parts.length, 3);
  assert.equal(hole.state.scene.parts[0].visible, false);
  assert.equal(hole.state.scene.parts[1].source.kind, 'hole');
  assert.equal(hole.state.scene.parts[2].source.kind, 'derived');
  assert.deepEqual([...hole.state.scene.parts[2].metadata.derivedFrom], ['a', hole.state.scene.parts[1].id]);
  assert.equal(hole.state.holeTool, false);
});

// ── Native OpenSCAD integration: compare native results with viewport operands ─

test(
  'native OpenSCAD union, subtract ordering, intersect, and chained booleans match viewport operands',
  { skip: installedOpenScad.command ? false : 'OpenSCAD is not installed' },
  async (t) => {
    const dir = await tempDir(t, 'forge3d-native-compare-');
    const sourceScad = path.join(dir, 'block-a.scad');
    await fs.writeFile(sourceScad, 'cube([20, 10, 10], center=true);\n');
    const originalStat = await fs.stat(sourceScad);

    const adapter = makeRealOpenScadAdapter();
    const runNative = async (operation, operands) => {
      const intent = createAssemblyBooleanIntent({ operation, operands });
      const result = await adapter.run(intent);
      return createDerivedBooleanPart({ intent, result: { ...result, stl: result.stlBuffer } });
    };

    // Operand A: 20x10x10 (Z-up) -> 20x10x10 in viewport, placed at viewport [0, 5, 0] (X: -10..10, Y: 0..10, Z: -5..5).
    // Operand B: 10x10x10, placed at viewport [10, 5, 0] (X: 5..15, Y: 0..10, Z: -5..5).
    // Overlap region: X: 5..10, Y: 0..10, Z: -5..5 (volume 5 * 10 * 10 = 500).
    const partA = makeBoxPart({
      id: 'part-a',
      name: 'Block A',
      size: [20, 10, 10],
      source: { kind: 'scad-file', filePath: sourceScad },
      transform: { position: [0, 5, 0] },
    });
    const partB = makeBoxPart({
      id: 'part-b',
      name: 'Block B',
      size: [10, 10, 10],
      transform: { position: [10, 5, 0] },
    });

    // Sanity check viewport operand boxes first.
    close(boxRange(partA), [-10, 10, 0, 10, -5, 5], 'viewport A');
    close(boxRange(partB), [5, 15, 0, 10, -5, 5], 'viewport B');

    // Union: X -10..15, Y 0..10, Z -5..5, volume = 2000 + 1000 - 500 = 2500.
    const unionPart = await runNative('union', [partA, partB]);
    close(boxRange(unionPart), [-10, 15, 0, 10, -5, 5], 'native union bounds');
    assert.ok(Math.abs(meshVolume(unionPart.geometry) - 2500) < 0.5, `union volume ${meshVolume(unionPart.geometry)}`);

    // Subtract A - B: X -10..5, Y 0..10, Z -5..5, volume = 2000 - 500 = 1500.
    const aMinusB = await runNative('subtract', [partA, partB]);
    close(boxRange(aMinusB), [-10, 5, 0, 10, -5, 5], 'native A - B bounds');
    assert.ok(Math.abs(meshVolume(aMinusB.geometry) - 1500) < 0.5, `A-B volume ${meshVolume(aMinusB.geometry)}`);

    // Subtract B - A (reversed order!): X 10..15, Y 0..10, Z -5..5, volume = 1000 - 500 = 500.
    const bMinusA = await runNative('subtract', [partB, partA]);
    close(boxRange(bMinusA), [10, 15, 0, 10, -5, 5], 'native B - A bounds');
    assert.ok(Math.abs(meshVolume(bMinusA.geometry) - 500) < 0.5, `B-A volume ${meshVolume(bMinusA.geometry)}`);
    assert.deepEqual(bMinusA.metadata.derivedFrom, ['part-b', 'part-a']);

    // Intersect: X 5..10, Y 0..10, Z -5..5, volume = 500.
    const intersectPart = await runNative('intersect', [partA, partB]);
    close(boxRange(intersectPart), [5, 10, 0, 10, -5, 5], 'native intersect bounds');
    assert.ok(Math.abs(meshVolume(intersectPart.geometry) - 500) < 0.5, `intersect volume ${meshVolume(intersectPart.geometry)}`);

    // Multi-operand subtract (A - B - C): remove left side too (X -10..-5) -> X -5..5, volume = 1000.
    const partC = makeBoxPart({
      id: 'part-c',
      name: 'Left Cutter',
      size: [10, 10, 10],
      transform: { position: [-10, 5, 0] },
    });
    const multiSub = await runNative('subtract', [partA, partB, partC]);
    close(boxRange(multiSub), [-5, 5, 0, 10, -5, 5], 'native 3-operand subtract bounds');
    assert.ok(Math.abs(meshVolume(multiSub.geometry) - 1000) < 0.5, `3-operand subtract volume ${meshVolume(multiSub.geometry)}`);

    // Chained boolean on a transformed derived part: rotate A-B 90° around Y and union with a third block.
    const movedDerived = { ...aMinusB, transform: { position: [0, 0, 0], rotation: [0, 90, 0], scale: [1, 1, 1] } };
    const expectedDerivedBox = getAssemblyPartWorldBox(movedDerived);
    const chained = await runNative('union', [movedDerived, partB]);
    const expectedUnionBox = expectedDerivedBox.clone().union(getAssemblyPartWorldBox(partB));
    close(
      boxRange(chained),
      [
        expectedUnionBox.min.x, expectedUnionBox.max.x,
        expectedUnionBox.min.y, expectedUnionBox.max.y,
        expectedUnionBox.min.z, expectedUnionBox.max.z,
      ],
      'chained rotated derived union matches viewport operand boxes',
    );

    // Disjoint intersect fails with a clean empty-geometry diagnostic.
    const farPart = makeBoxPart({ id: 'far', name: 'Far Block', size: [10, 10, 10], transform: { position: [100, 5, 0] } });
    await assert.rejects(
      runNative('intersect', [partA, farPart]),
      (err) => {
        assert.match(err.forgeMessage, /Boolean intersect produced empty geometry/);
        assert.doesNotMatch(err.forgeMessage, /operand-0\.stl|boolean\.scad/);
        return true;
      },
    );

    // Original .scad source file on disk is completely untouched.
    assert.equal(await fs.readFile(sourceScad, 'utf8'), 'cube([20, 10, 10], center=true);\n');
    assert.equal((await fs.stat(sourceScad)).mtimeMs, originalStat.mtimeMs);
  },
);
