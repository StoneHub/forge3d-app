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
import {
  createAssemblyGeometryFromDesignGeometry,
  createAssemblyPart,
  getAssemblyPartWorldBox,
} from '../src/forge3d/assembly.js';
import {
  applyAssemblyBooleanResult,
  createAssemblyBooleanIntent,
  createBooleanError,
  createDerivedBooleanPart,
} from '../src/forge3d/assembly-boolean.js';
import {
  getOrderedSelectedParts,
  normalizeAssemblySelection,
  removePartFromSelection,
  selectPartRange,
  selectSinglePart,
  setPrimarySelectedPart,
  swapPrimaryWithSecondary,
  togglePartInSelection,
} from '../src/forge3d/assembly-selection.js';
import {
  applyAssemblySplitResult,
  buildSplitHalfName,
  createSplitTool,
} from '../src/forge3d/assembly-split.js';
import { createHistoryState, pushHistoryState, undoHistoryState } from '../src/forge3d/history.js';
import { buildAssemblyProject, openAssemblyProject } from '../src/forge3d/assembly-project.js';
import {
  openAssemblyProjectFile,
  saveAssemblyProjectFile,
  validateAssemblyProject,
  viewportPositionsToStl,
} from '../electron/assembly-project-io.mjs';
import { createOpenScadBooleanAdapter } from '../electron/assembly-boolean-openscad.mjs';
import { resolveOpenScadLaunch } from '../electron/openscad-bin.mjs';

const execFileAsync = promisify(execFile);
const installedOpenScad = resolveOpenScadLaunch();

function close(actual, expected, message, tolerance = 0.05) {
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

async function tempDir(t, prefix = 'forge3d-modify-test-') {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

function makeRealOpenScadAdapter() {
  return createOpenScadBooleanAdapter({
    createWorkDir: () => fs.mkdtemp(path.join(os.tmpdir(), 'forge3d-modify-native-')),
    renderInput: async (inputPath, outputPath, { cwd }) => {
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
    },
  });
}

async function runNativeBoolean(adapter, operation, operands, { name, extraMetadata } = {}) {
  const intent = createAssemblyBooleanIntent({ operation, operands });
  const result = await adapter.run(intent);
  return createDerivedBooleanPart({
    intent,
    result: { ...result, stl: result.stlBuffer },
    name,
    extraMetadata,
  });
}

// ── Multi-selection & Primary/Reference Part ──────────────────────────────

test('multi-selection tracks visible count, explicit primary/reference part, range, swap, and pruning', () => {
  const parts = [
    makeBoxPart({ id: 'base', name: 'Base Plate' }),
    makeBoxPart({ id: 'boss', name: 'Mounting Boss' }),
    makeBoxPart({ id: 'pin', name: 'Alignment Pin' }),
    makeBoxPart({ id: 'cap', name: 'Cap' }),
  ];

  let scene = { parts, selectedPartId: 'base', selectedPartIds: ['base'] };
  scene = togglePartInSelection(scene, 'pin');
  assert.equal(scene.selectedPartId, 'base');
  assert.deepEqual(scene.selectedPartIds, ['base', 'pin']);

  // Promote secondary to explicit primary; primary stays index 0.
  scene = setPrimarySelectedPart(scene, 'pin');
  assert.equal(scene.selectedPartId, 'pin');
  assert.deepEqual(scene.selectedPartIds, ['pin', 'base']);
  assert.deepEqual(getOrderedSelectedParts(scene).map((p) => p.id), ['pin', 'base']);

  // Swap primary with secondary (used by Subtract).
  scene = swapPrimaryWithSecondary(scene);
  assert.equal(scene.selectedPartId, 'base');
  assert.deepEqual(scene.selectedPartIds, ['base', 'pin']);

  // Shift-range selects inclusive span while keeping primary fixed.
  scene = selectPartRange(scene, 'cap');
  assert.equal(scene.selectedPartId, 'base');
  assert.deepEqual(scene.selectedPartIds, ['base', 'pin', 'boss', 'cap']);

  // Removing primary promotes the next selected part cleanly.
  scene = removePartFromSelection(scene, 'base');
  assert.equal(scene.selectedPartId, 'pin');
  assert.deepEqual(scene.selectedPartIds, ['pin', 'boss', 'cap']);

  // Single selection collapses multi-selection back to one part.
  scene = selectSinglePart(scene, 'boss');
  assert.deepEqual(scene.selectedPartIds, ['boss']);
  assert.equal(scene.selectedPartId, 'boss');

  // Normalization prunes deleted part IDs and deduplicates.
  const pruned = normalizeAssemblySelection({
    parts: [parts[1], parts[3]],
    selectedPartId: 'deleted',
    selectedPartIds: ['deleted', 'cap', 'cap', 'boss'],
  });
  assert.equal(pruned.selectedPartId, 'cap');
  assert.deepEqual(pruned.selectedPartIds, ['cap', 'boss']);
});

// ── Split plane classification & dynamic full-bounds sizing ───────────────

test('split plane rejects tangent/coplanar outer faces and outside planes, and scales dynamically to huge parts', () => {
  const block = makeBoxPart({
    id: 'block',
    name: 'Block',
    size: [20, 10, 10], // X: -10..10, Y: -5..5, Z: -5..5 in viewport
    transform: { position: [0, 25, 0] }, // floating above floor at Y=20..30
  });

  // Centered X split intersects cleanly.
  const center = createSplitTool(block, { mode: 'x', offset: 0, keep: 'both' });
  assert.equal(center.status, 'intersects');
  assert.equal(center.canApply, true);
  assert.equal(center.statusMessage, null);
  close([center.offsetRange.min, center.offsetRange.max], [-10, 10], 'X offset range');
  center.geometry.dispose();

  // Tangent / coplanar outer faces (+10 and -10) are rejected cleanly.
  const tangentMax = createSplitTool(block, { mode: 'x', offset: 10, keep: 'both' }, { includeGeometry: false });
  assert.equal(tangentMax.status, 'tangent');
  assert.equal(tangentMax.canApply, false);
  assert.equal(tangentMax.emptySide, 'positive');
  assert.match(tangentMax.statusMessage, /coplanar/i);

  const tangentMin = createSplitTool(block, { mode: 'x', offset: -10, keep: 'both' }, { includeGeometry: false });
  assert.equal(tangentMin.status, 'tangent');
  assert.equal(tangentMin.canApply, false);
  assert.equal(tangentMin.emptySide, 'negative');

  // Strictly outside plane is rejected cleanly.
  const outside = createSplitTool(block, { mode: 'x', offset: 15, keep: 'both' }, { includeGeometry: false });
  assert.equal(outside.status, 'outside');
  assert.equal(outside.canApply, false);
  assert.match(outside.statusMessage, /outside/i);

  // Huge part (5000mm wide, shifted far from origin): cutter scales well beyond full bounds (never fixed-size).
  const huge = makeBoxPart({
    id: 'huge',
    name: 'Huge Beam',
    size: [5000, 200, 300],
    transform: { position: [3000, 1500, -2000] },
  });
  const hugeSplit = createSplitTool(huge, { mode: 'x', offset: 0, keep: 'both' });
  assert.equal(hugeSplit.canApply, true);
  assert.ok(hugeSplit.halfSpaceSize[0] > 300, 'half-space covers full V/U span');
  assert.ok(hugeSplit.halfSpaceSize[2] > 2500, 'half-space covers full +X half of 5000mm beam');
  const cutterBox = new THREE.Box3().setFromBufferAttribute(hugeSplit.geometry.getAttribute('position'));
  const hugeBox = getAssemblyPartWorldBox(huge);
  assert.ok(cutterBox.max.x > hugeBox.max.x + 100, 'cutter exceeds huge part max X');
  assert.ok(cutterBox.max.y > hugeBox.max.y + 100, 'cutter exceeds huge part max Y');
  assert.ok(cutterBox.min.y < hugeBox.min.y - 100, 'cutter exceeds huge part min Y');
  assert.ok(cutterBox.max.z > hugeBox.max.z + 100, 'cutter exceeds huge part max Z');
  assert.ok(cutterBox.min.z < hugeBox.min.z - 100, 'cutter exceeds huge part min Z');
  hugeSplit.geometry.dispose();
});

// ── Native OpenSCAD Merge (2+ overlapping & disjoint) + Undo + .forge3d ───

test(
  'native Merge handles 3 overlapping solids, disjoint shells, undo, and .forge3d round-trip',
  { skip: installedOpenScad.command ? false : 'OpenSCAD is not installed' },
  async (t) => {
    const dir = await tempDir(t, 'forge3d-merge-native-');
    const adapter = makeRealOpenScadAdapter();

    // 3 overlapping solids:
    // A: X 0..20, Y 0..10, Z 0..10 (vol 2000)
    // B: X 10..30, Y 0..10, Z 0..10 (vol 2000; overlap with A = 1000)
    // C: X 20..40, Y 0..10, Z 0..10 (vol 2000; overlap with B = 1000)
    // Combined X 0..40, Y 0..10, Z 0..10 -> exact volume = 4000.
    const a = makeBoxPart({ id: 'a', name: 'Left', size: [20, 10, 10], transform: { position: [10, 5, 5] } });
    const b = makeBoxPart({ id: 'b', name: 'Mid', size: [20, 10, 10], transform: { position: [20, 5, 5] } });
    const c = makeBoxPart({ id: 'c', name: 'Right', size: [20, 10, 10], transform: { position: [30, 5, 5] } });

    const merged = await runNativeBoolean(adapter, 'union', [a, b, c]);
    assert.ok(Math.abs(meshVolume(merged.geometry) - 4000) < 1, `3-part merge volume ${meshVolume(merged.geometry)}`);
    close(boxRange(merged), [0, 40, 0, 10, 0, 10], '3-part merge bounds');
    assert.deepEqual(merged.metadata.derivedFrom, ['a', 'b', 'c']);

    // Single undo step restores all 3 inputs visible.
    const initialScene = { parts: [a, b, c], selectedPartId: 'a', selectedPartIds: ['a', 'b', 'c'], snap: { enabled: true, translateStepMm: 1, rotateStepDeg: 15 } };
    let history = createHistoryState(initialScene);
    const mergedScene = applyAssemblyBooleanResult(initialScene, { derivedPart: merged, operandIds: ['a', 'b', 'c'] });
    history = pushHistoryState(history, mergedScene);
    assert.equal(history.present.parts.filter((p) => p.visible).length, 1);
    const undone = undoHistoryState(history);
    assert.equal(undone.changed, true);
    assert.equal(undone.state.present.parts.length, 3);
    assert.equal(undone.state.present.parts.every((p) => p.visible), true);

    // .forge3d round-trip preserves all 3 operands and provenance.
    const projectPath = path.join(dir, 'merged.forge3d');
    await saveAssemblyProjectFile({ filePath: projectPath, ...buildAssemblyProject(mergedScene) });
    const savedDoc = JSON.parse(await fs.readFile(projectPath, 'utf8'));
    assert.equal(validateAssemblyProject(savedDoc), null);
    const reopened = openAssemblyProject(await openAssemblyProjectFile(projectPath));
    const reopenedMerged = reopened.scene.parts.find((p) => p.id === merged.id);
    assert.deepEqual(reopenedMerged.metadata.derivedFrom, ['a', 'b', 'c']);
    assert.equal(reopenedMerged.metadata.operation, 'union');

    // Disjoint solids remain separate shells inside one merged result with exact sum volume.
    const far = makeBoxPart({ id: 'far', name: 'Island', size: [10, 10, 10], transform: { position: [100, 5, 5] } });
    const disjointMerged = await runNativeBoolean(adapter, 'union', [a, far]);
    assert.ok(Math.abs(meshVolume(disjointMerged.geometry) - 3000) < 1, `disjoint merge volume ${meshVolume(disjointMerged.geometry)}`);
    close(boxRange(disjointMerged), [0, 105, 0, 10, 0, 10], 'disjoint merge bounds');
  },
);

// ── Native OpenSCAD Plane Split (axis, oblique, huge, step-coplanar, multi-shell, .forge3d) ──

test(
  'native Plane Split conserves volume across axis, oblique, huge, coplanar-step, and multi-shell parts without moving halves',
  { skip: installedOpenScad.command ? false : 'OpenSCAD is not installed' },
  async (t) => {
    const dir = await tempDir(t, 'forge3d-split-native-');
    const adapter = makeRealOpenScadAdapter();

    async function splitPart(target, spec) {
      const tool = createSplitTool(target, spec, { includeGeometry: true });
      assert.equal(tool.canApply, true, `expected split to apply: ${tool.statusMessage}`);
      const cutter = createAssemblyPart({
        name: `${target.name} · Split Plane`,
        source: { kind: 'split', filePath: null },
        geometry: tool.geometry,
        visible: false,
        metadata: { split: { mode: tool.mode, normal: tool.normal, origin: tool.origin, offset: tool.offset, keep: tool.keep }, scad: tool.scad },
      });
      tool.geometry.dispose();
      const pos = await runNativeBoolean(adapter, 'intersect', [target, cutter], {
        name: buildSplitHalfName(target.name, 'positive'),
        extraMetadata: { split: { side: 'positive', mode: tool.mode, normal: tool.normal, origin: tool.origin, offset: tool.offset }, scad: tool.scad },
      });
      const neg = await runNativeBoolean(adapter, 'subtract', [target, cutter], {
        name: buildSplitHalfName(target.name, 'negative'),
        extraMetadata: { split: { side: 'negative', mode: tool.mode, normal: tool.normal, origin: tool.origin, offset: tool.offset }, scad: tool.scad },
      });
      return { cutter, pos, neg };
    }

    // 1. Known-volume floating block (20x10x10 at Y=25 -> Y in [20, 30], never floor-aligned!)
    const block = makeBoxPart({
      id: 'block',
      name: 'Block',
      size: [20, 10, 10],
      transform: { position: [5, 25, -3] }, // X: -5..15, Y: 20..30, Z: -8..2
    });
    const { cutter, pos, neg } = await splitPart(block, { mode: 'x', offset: 2, keep: 'both' });
    // Anchor X = 5, offset = +2 -> plane at X = 7.
    // Positive half: X 7..15 (width 8, vol 800), Negative half: X -5..7 (width 12, vol 1200).
    assert.ok(Math.abs(meshVolume(pos.geometry) - 800) < 1, `pos volume ${meshVolume(pos.geometry)}`);
    assert.ok(Math.abs(meshVolume(neg.geometry) - 1200) < 1, `neg volume ${meshVolume(neg.geometry)}`);
    // Halves MUST stay in their exact original world positions (Y=20..30, not dropped to Y=0!).
    close(boxRange(pos), [7, 15, 20, 30, -8, 2], 'positive half stayed in place');
    close(boxRange(neg), [-5, 7, 20, 30, -8, 2], 'negative half stayed in place');

    // Undo and .forge3d v2 round-trip.
    const beforeSplit = { parts: [block], selectedPartId: 'block', selectedPartIds: ['block'], snap: { enabled: true, translateStepMm: 1, rotateStepDeg: 15 } };
    const afterSplit = applyAssemblySplitResult(beforeSplit, { targetId: 'block', cutterPart: cutter, derivedParts: [pos, neg] });
    assert.equal(afterSplit.parts.length, 4);
    assert.equal(afterSplit.parts[0].visible, false);
    assert.equal(afterSplit.parts[1].source.kind, 'split');
    assert.equal(afterSplit.parts[1].visible, false);
    assert.equal(afterSplit.parts[2].visible, true);
    assert.equal(afterSplit.parts[3].visible, true);

    let history = pushHistoryState(createHistoryState(beforeSplit), afterSplit);
    const undone = undoHistoryState(history);
    assert.equal(undone.state.present.parts.length, 1);
    assert.equal(undone.state.present.parts[0].visible, true);

    const projectPath = path.join(dir, 'split.forge3d');
    await saveAssemblyProjectFile({ filePath: projectPath, ...buildAssemblyProject(afterSplit) });
    const savedDoc = JSON.parse(await fs.readFile(projectPath, 'utf8'));
    assert.equal(validateAssemblyProject(savedDoc), null);
    const reopened = openAssemblyProject(await openAssemblyProjectFile(projectPath));
    const reopenedCutter = reopened.scene.parts.find((p) => p.id === cutter.id);
    const reopenedPos = reopened.scene.parts.find((p) => p.id === pos.id);
    const reopenedNeg = reopened.scene.parts.find((p) => p.id === neg.id);
    assert.equal(reopenedCutter.source.kind, 'split');
    assert.equal(reopenedCutter.visible, false);
    assert.deepEqual(reopenedPos.metadata.derivedFrom, ['block', cutter.id]);
    assert.equal(reopenedPos.metadata.operation, 'intersect');
    assert.deepEqual(reopenedNeg.metadata.derivedFrom, ['block', cutter.id]);
    assert.equal(reopenedNeg.metadata.operation, 'subtract');
    close(boxRange(reopenedPos), [7, 15, 20, 30, -8, 2], 'reopened pos bounds');
    close(boxRange(reopenedNeg), [-5, 7, 20, 30, -8, 2], 'reopened neg bounds');

    // 2. Oblique cut via face-pick normal [1, 1, 0] through center of 20x20x10 cube (vol 4000 -> 2000 + 2000).
    const cube = makeBoxPart({ id: 'cube', name: 'Cube', size: [20, 10, 20], transform: { position: [0, 10, 0] } });
    const oblique = await splitPart(cube, {
      mode: 'face',
      offset: 0,
      keep: 'both',
      facePick: { position: [0, 10, 0], normal: [1, 1, 0] },
    });
    assert.ok(Math.abs(meshVolume(oblique.pos.geometry) - 2000) < 2, `oblique pos vol ${meshVolume(oblique.pos.geometry)}`);
    assert.ok(Math.abs(meshVolume(oblique.neg.geometry) - 2000) < 2, `oblique neg vol ${meshVolume(oblique.neg.geometry)}`);

    // 3. Large part (4000mm wide at X=2500) proves full-bounds half-space never clips large models.
    const beam = makeBoxPart({ id: 'beam', name: 'Beam', size: [4000, 100, 100], transform: { position: [2500, 50, 0] } });
    const beamSplit = await splitPart(beam, { mode: 'x', offset: 0, keep: 'both' });
    const expectedHalfVol = 2000 * 100 * 100;
    assert.ok(Math.abs(meshVolume(beamSplit.pos.geometry) - expectedHalfVol) < 50, `beam pos vol ${meshVolume(beamSplit.pos.geometry)}`);
    assert.ok(Math.abs(meshVolume(beamSplit.neg.geometry) - expectedHalfVol) < 50, `beam neg vol ${meshVolume(beamSplit.neg.geometry)}`);

    // 4. Coplanar interior step face (L-bracket formed from two joined boxes, split right along the step plane at X=0).
    const stepLow = makeBoxPart({ id: 'step-low', name: 'Low', size: [20, 10, 10], transform: { position: [0, 5, 0] } });
    const stepHigh = makeBoxPart({ id: 'step-high', name: 'High', size: [10, 10, 10], transform: { position: [5, 15, 0] } });
    const lBracket = await runNativeBoolean(adapter, 'union', [stepLow, stepHigh]);
    // Split at X=0 (anchor X=0, offset=0): coplanar with stepHigh's left vertical face at X=0!
    const stepSplit = await splitPart(lBracket, { mode: 'x', offset: 0, keep: 'both' });
    assert.ok(Math.abs(meshVolume(stepSplit.pos.geometry) - 2000) < 2, `step pos vol ${meshVolume(stepSplit.pos.geometry)}`);
    assert.ok(Math.abs(meshVolume(stepSplit.neg.geometry) - 1000) < 2, `step neg vol ${meshVolume(stepSplit.neg.geometry)}`);

    // 5. Multiple shells (disjoint merged cubes split cleanly into two separate parts).
    const shellA = makeBoxPart({ id: 'shell-a', name: 'Shell A', size: [10, 10, 10], transform: { position: [-20, 5, 0] } });
    const shellB = makeBoxPart({ id: 'shell-b', name: 'Shell B', size: [10, 10, 10], transform: { position: [20, 5, 0] } });
    const multiShell = await runNativeBoolean(adapter, 'union', [shellA, shellB]);
    const shellSplit = await splitPart(multiShell, { mode: 'x', offset: 0, keep: 'both' });
    assert.ok(Math.abs(meshVolume(shellSplit.pos.geometry) - 1000) < 1);
    assert.ok(Math.abs(meshVolume(shellSplit.neg.geometry) - 1000) < 1);
    close(boxRange(shellSplit.pos), [15, 25, 0, 10, -5, 5], 'multi-shell pos stayed in place');
    close(boxRange(shellSplit.neg), [-25, -15, 0, 10, -5, 5], 'multi-shell neg stayed in place');
  },
);

// ── Viewport toolbar & Modify UI contract ─────────────────────────────────

test('ViewportPane replaces standalone Hole with compact Measure · Modify ▾ · View ▾ and excludes unavailable tools', () => {
  const viewportSource = fsSync.readFileSync(new URL('../src/forge3d/viewport-pane.jsx', import.meta.url), 'utf8');
  assert.match(viewportSource, /Measure<\/button>|\sMeasure\s*<\/button>/);
  assert.match(viewportSource, /Modify ▾/);
  assert.match(viewportSource, /View ▾/);
  assert.doesNotMatch(viewportSource, /⊖ Hole/, 'standalone Hole toolbar button is removed');
  for (const label of ["label: 'Hole'", "label: 'Merge'", "label: 'Split'", "label: 'Subtract'", "label: 'Intersect'"]) {
    assert.ok(viewportSource.includes(label), `Modify menu includes ${label}`);
  }
  assert.doesNotMatch(viewportSource, /label:\s*['"](Align|Hollow|Shell)['"]/i, 'unavailable tools stay out of Modify menu');
});

test('Forge3D handleApplyMultiBoolean and handleApplySplit preserve scene usability on failure and guard stale operands', async () => {
  const forgeSource = fsSync.readFileSync(new URL('../src/Forge3D.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  function extractCallback(name, next) {
    const start = forgeSource.indexOf(`  const ${name} = useCallback`);
    const end = forgeSource.indexOf(`  const ${next} = useCallback`, start);
    assert.ok(start >= 0 && end > start, `extract ${name}..${next}`);
    return forgeSource.slice(start, end);
  }
  const splitStart = forgeSource.indexOf('  const handleApplySplit = useCallback');
  const splitEnd = forgeSource.indexOf('  const loadFileSnapshot = useCallback', splitStart);
  assert.ok(splitStart >= 0 && splitEnd > splitStart, 'extract handleApplySplit');

  const a = makeBoxPart({ id: 'a', name: 'Block', size: [20, 10, 10], transform: { position: [0, 15, 0] } });
  const b = makeBoxPart({ id: 'b', name: 'Boss', size: [10, 10, 10], transform: { position: [5, 15, 0] } });
  const fakeStl = Array.from(viewportPositionsToStl(a.geometry.getAttribute('position').array));

  function makeHarness({ selectedParts, splitKeep = 'both', splitOffset = 0, forgeAPI }) {
    const state = {
      scene: { parts: [a, b], selectedPartId: selectedParts[0]?.id || null, selectedPartIds: selectedParts.map((p) => p.id) },
      status: null,
      activeTab: 'console',
      activeModifyTool: 'split',
      modifyError: '',
      result: { objects: [], logs: [], errors: [], warnings: [], variables: {} },
      booleanState: { running: false, operation: null },
      fitCount: 0,
    };
    const latestAssemblySceneRef = { current: state.scene };
    const splitTarget = selectedParts[0] || null;
    const splitPreview = splitTarget ? createSplitTool(splitTarget, { mode: 'x', offset: splitOffset, keep: splitKeep }, { includeGeometry: true }) : null;
    const env = {
      useCallback: (fn) => fn,
      forgeAPI,
      createAssemblyBooleanIntent,
      createDerivedBooleanPart,
      createBooleanError,
      applyAssemblyBooleanResult,
      applyAssemblySplitResult,
      buildSplitHalfName,
      createAssemblyPart,
      booleanRequestIdRef: { current: 0 },
      activeBooleanRequestIdRef: { current: null },
      latestAssemblySceneRef,
      selectedAssemblyParts: selectedParts,
      booleanBusy: false,
      splitTarget,
      splitPreview,
      splitState: { mode: 'x', offset: splitOffset, keep: splitKeep, facePick: null },
      setAssemblyBooleanState: (next) => { state.booleanState = next; },
      setStatusMessage: (msg) => { state.status = msg; },
      setActiveTab: (tab) => { state.activeTab = tab; },
      setActiveModifyTool: (tool) => { state.activeModifyTool = tool; },
      setModifyError: (err) => { state.modifyError = err; },
      queueAssemblyFitView: () => { state.fitCount += 1; },
      setResult: (update) => {
        const next = typeof update === 'function' ? update(state.result) : update;
        state.result = { ...next, errors: [...(next.errors || [])], warnings: [...(next.warnings || [])] };
      },
      updateAssemblyScene: (updater) => {
        state.scene = typeof updater === 'function' ? updater(state.scene) : updater;
        latestAssemblySceneRef.current = state.scene;
      },
    };
    vm.runInNewContext(
      extractCallback('cancelActiveBoolean', 'runAssemblyBooleanOperation')
        + extractCallback('runAssemblyBooleanOperation', 'handleRunBooleanOperation')
        + extractCallback('handleApplyMultiBoolean', 'handleApplySplit')
        + forgeSource.slice(splitStart, splitEnd)
        + ';globalThis.applyMulti = handleApplyMultiBoolean; globalThis.applySplit = handleApplySplit;',
      env,
    );
    return { env, state };
  }

  // Multi-part merge success
  const mergeOk = makeHarness({
    selectedParts: [a, b],
    forgeAPI: {
      runAssemblyBoolean: async () => ({ ok: true, engine: 'openscad', stl: fakeStl, warnings: [] }),
      cancelAssemblyBoolean: async () => ({ cancelled: true }),
    },
  });
  await mergeOk.env.applyMulti('union');
  assert.equal(mergeOk.state.scene.parts.length, 3);
  assert.equal(mergeOk.state.scene.parts[0].visible, false);
  assert.equal(mergeOk.state.scene.parts[1].visible, false);
  assert.equal(mergeOk.state.scene.parts[2].source.kind, 'derived');
  assert.equal(mergeOk.state.activeModifyTool, null);

  // Split both halves success -> calls intersect + subtract and appends cutter + 2 halves
  const splitOps = [];
  const splitOk = makeHarness({
    selectedParts: [a],
    splitKeep: 'both',
    splitOffset: 0,
    forgeAPI: {
      runAssemblyBoolean: async (payload) => {
        splitOps.push(payload.operation);
        return { ok: true, engine: 'openscad', stl: fakeStl, warnings: [] };
      },
      cancelAssemblyBoolean: async () => ({ cancelled: true }),
    },
  });
  await splitOk.env.applySplit();
  assert.deepEqual(splitOps, ['intersect', 'subtract']);
  assert.equal(splitOk.state.scene.parts.length, 5); // a (hidden), b, cutter (hidden), +, -
  assert.equal(splitOk.state.scene.parts[0].visible, false);
  assert.equal(splitOk.state.scene.parts[2].source.kind, 'split');
  assert.equal(splitOk.state.scene.parts[2].visible, false);
  assert.equal(splitOk.state.scene.parts[3].name, 'Block · +');
  assert.equal(splitOk.state.scene.parts[4].name, 'Block · −');
  assert.equal(splitOk.state.activeModifyTool, null);

  // Tangent split rejected before calling backend; scene untouched
  let backendCalled = false;
  const splitTangent = makeHarness({
    selectedParts: [a],
    splitKeep: 'both',
    splitOffset: 10, // outer face
    forgeAPI: {
      runAssemblyBoolean: async () => {
        backendCalled = true;
        return { ok: true, engine: 'openscad', stl: fakeStl, warnings: [] };
      },
      cancelAssemblyBoolean: async () => ({ cancelled: true }),
    },
  });
  await splitTangent.env.applySplit();
  assert.equal(backendCalled, false);
  assert.equal(splitTangent.state.scene.parts.length, 2);
  assert.match(splitTangent.state.modifyError, /coplanar/i);

  // Split failure on second half leaves scene untouched
  let callIndex = 0;
  const splitFail = makeHarness({
    selectedParts: [a],
    splitKeep: 'both',
    splitOffset: 0,
    forgeAPI: {
      runAssemblyBoolean: async () => {
        callIndex += 1;
        if (callIndex === 1) return { ok: true, engine: 'openscad', stl: fakeStl, warnings: [] };
        return { ok: false, error: 'Boolean subtract produced empty geometry.', diagnostics: { warnings: [] } };
      },
      cancelAssemblyBoolean: async () => ({ cancelled: true }),
    },
  });
  await splitFail.env.applySplit();
  assert.equal(splitFail.state.scene.parts.length, 2);
  assert.equal(splitFail.state.scene.parts[0].visible, true);
  assert.equal(splitFail.state.activeTab, 'errors');
  assert.match(splitFail.state.modifyError, /empty geometry/i);
});
