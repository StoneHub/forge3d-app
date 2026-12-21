import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import * as THREE from 'three';
import { createAssemblyPart } from '../src/forge3d/assembly.js';
import { buildAssemblyProject, openAssemblyProject } from '../src/forge3d/assembly-project.js';
import { openAssemblyProjectFile, saveAssemblyProjectFile } from '../electron/assembly-project-io.mjs';
import {
  appendMeasurementPick,
  getAssemblyPartMeasurementSignature,
  getMeasurementStaleReason,
  isMeasurementEntryStale,
  seedMeasurementPartSnapshots,
} from '../src/forge3d/measurement.js';

function makePart(id, name, { size = [10, 6, 4], transform = {}, lastGood = null } = {}) {
  return createAssemblyPart({
    id,
    name,
    geometry: new THREE.BoxGeometry(...size).toNonIndexed(),
    transform: {
      position: transform.position || [0, 0, 0],
      rotation: transform.rotation || [0, 0, 0],
      scale: transform.scale || [1, 1, 1],
    },
    ...(lastGood ? { build: { lastGood } } : {}),
  });
}

test('logged measurements turn stale on referenced part transform, rebuild, or deletion without affecting untouched parts (#82)', () => {
  const partA = makePart('a', 'Plate', { size: [10, 6, 4], lastGood: 'a'.repeat(64) });
  const partB = makePart('b', 'Boss', { size: [4, 4, 4], transform: { position: [20, 0, 0] }, lastGood: 'b'.repeat(64) });
  const parts = [partA, partB];
  const byId = new Map(parts.map((p) => [p.id, p]));
  const resolveName = (id) => byId.get(id)?.name || 'Measurement';
  const resolveSnap = (id) => getAssemblyPartMeasurementSignature(byId.get(id));

  let state = { enabled: true, points: [], distance: null, history: [] };
  state = appendMeasurementPick(state, { position: [0, 0, 0], partId: 'a' }, resolveName, resolveSnap).nextMeasurement;
  const loggedA = appendMeasurementPick(state, { position: [10, 0, 0], partId: 'a' }, resolveName, resolveSnap);
  state = loggedA.nextMeasurement;
  state = appendMeasurementPick(state, { position: [20, 0, 0], partId: 'b' }, resolveName, resolveSnap).nextMeasurement;
  const loggedB = appendMeasurementPick(state, { position: [24, 0, 0], partId: 'b' }, resolveName, resolveSnap);
  state = loggedB.nextMeasurement;

  const entryA = loggedA.entry;
  const entryB = loggedB.entry;
  assert.equal(entryA.distance, 10);
  assert.equal(entryB.distance, 4);
  assert.equal(isMeasurementEntryStale(entryA, parts), false);
  assert.equal(isMeasurementEntryStale(entryB, parts), false);

  // Move partA -> entryA becomes stale, entryB stays current, logged distance unchanged.
  const movedA = { ...partA, transform: { ...partA.transform, position: [5, 0, 0] } };
  assert.equal(isMeasurementEntryStale(entryA, [movedA, partB]), true);
  assert.match(getMeasurementStaleReason(entryA, [movedA, partB]), /Plate/);
  assert.equal(entryA.distance, 10, 'historical world-space distance is preserved');
  assert.equal(isMeasurementEntryStale(entryB, [movedA, partB]), false);

  // Rotate or scale partA -> entryA becomes stale.
  const rotatedA = { ...partA, transform: { ...partA.transform, rotation: [0, 45, 0] } };
  const scaledA = { ...partA, transform: { ...partA.transform, scale: [1, 2, 1] } };
  assert.equal(isMeasurementEntryStale(entryA, [rotatedA, partB]), true);
  assert.equal(isMeasurementEntryStale(entryA, [scaledA, partB]), true);

  // Rebuild partA with new geometry/hash -> entryA becomes stale.
  const rebuiltA = makePart('a', 'Plate', { size: [14, 6, 4], lastGood: 'c'.repeat(64) });
  assert.equal(isMeasurementEntryStale(entryA, [rebuiltA, partB]), true);
  assert.equal(isMeasurementEntryStale(entryB, [rebuiltA, partB]), false);

  // Delete partA -> entryA reports removal while entryB remains current.
  assert.equal(isMeasurementEntryStale(entryA, [partB]), true);
  assert.match(getMeasurementStaleReason(entryA, [partB]), /removed/);
  assert.equal(isMeasurementEntryStale(entryB, [partB]), false);
});

test('reopened .forge3d measurements remain schema-clean on disk and seed staleness snapshots on open (#82)', async (t) => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'forge3d-measure-stale-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const partA = makePart('a', 'Plate', { size: [10, 6, 4] });
  const snap = getAssemblyPartMeasurementSignature(partA);
  const measurement = {
    enabled: false,
    points: [],
    distance: null,
    history: [{
      id: 'm1',
      label: 'Plate',
      distance: 10,
      createdAt: 1700000000000,
      points: [
        { position: [0, 0, 0], partId: 'a' },
        { position: [10, 0, 0], partId: 'a' },
      ],
      partSnapshots: { a: snap },
    }],
  };

  const projectPath = path.join(dir, 'measure.forge3d');
  await saveAssemblyProjectFile({ filePath: projectPath, ...buildAssemblyProject({ parts: [partA] }, measurement) });

  // Disk .forge3d stays v2 schema-clean (no partSnapshots persisted).
  const diskDoc = JSON.parse(await fs.readFile(projectPath, 'utf8'));
  assert.equal('partSnapshots' in diskDoc.measurements[0], false);

  // Reopen + seed snapshots from reopened parts -> initially current, stale once moved.
  const reopened = openAssemblyProject(await openAssemblyProjectFile(projectPath));
  const [reopenedEntry] = seedMeasurementPartSnapshots(reopened.measurement.history, reopened.scene.parts);
  assert.equal(isMeasurementEntryStale(reopenedEntry, reopened.scene.parts), false);
  const movedReopened = [{ ...reopened.scene.parts[0], transform: { ...reopened.scene.parts[0].transform, position: [12, 0, 0] } }];
  assert.equal(isMeasurementEntryStale(reopenedEntry, movedReopened), true);
});
