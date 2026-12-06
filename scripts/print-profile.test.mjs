import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';

import {
  DEFAULT_PRINTER_ID,
  PRINTERS,
  defaultSettingsFor,
  formatDuration,
  getPrinter,
  normalizePrintProfile,
  printBedFor,
} from '../src/forge3d/print-profile.js';
import { createSlicePreview, drawCountForLayer, listFeatureTypes, setSlicePreviewLayer, slicePlacement } from '../src/forge3d/slice-preview.js';

test('ships the Geeetech M1 first and a generic 220 mm printer', () => {
  assert.equal(DEFAULT_PRINTER_ID, 'geeetech-m1');
  assert.deepEqual(PRINTERS.map((printer) => printer.id), ['geeetech-m1', 'generic-220']);
  assert.deepEqual(printBedFor(normalizePrintProfile()), { widthMm: 105, depthMm: 105, heightMm: 95 });
  assert.deepEqual(printBedFor({ printerId: 'generic-220' }), { widthMm: 220, depthMm: 220, heightMm: 250 });
  assert.equal(getPrinter('no-such-printer').id, 'geeetech-m1');
});

test('an empty profile gets the printer defaults', () => {
  const profile = normalizePrintProfile();
  assert.equal(profile.printerId, 'geeetech-m1');
  assert.deepEqual(profile.settings, {
    layerHeightMm: 0.2, perimeters: 2, infillPercent: 20, supports: false,
    adhesion: 'brim', brimWidthMm: 2, nozzleTempC: 210, bedTempC: 60, printSpeed: 120,
  });
  assert.equal(profile.printer.defaults, undefined);
  assert.match(profile.printer.startGcode, /first_layer_temperature\[0\]/);
  assert.deepEqual(defaultSettingsFor('generic-220').adhesion, 'skirt');
});

test('clamps numbers to the printer and drops unknown keys', () => {
  const { settings } = normalizePrintProfile({
    printerId: 'geeetech-m1',
    settings: { layerHeightMm: 3, perimeters: 2.6, infillPercent: -5, nozzleTempC: 290, bedTempC: 110, printSpeed: 'fast', adhesion: 'tape', supports: 'yes', rogue: 1 },
  });
  assert.equal(settings.layerHeightMm, 0.32); // 80 % of a 0.4 mm nozzle
  assert.equal(settings.perimeters, 3);
  assert.equal(settings.infillPercent, 0);
  assert.equal(settings.nozzleTempC, 230); // the M1's limit
  assert.equal(settings.bedTempC, 60);
  assert.equal(settings.printSpeed, 120);
  assert.equal(settings.adhesion, 'brim');
  assert.equal(settings.supports, true);
  assert.equal('rogue' in settings, false);
});

test('settings stored for another printer are not carried over', () => {
  const { settings } = normalizePrintProfile({ printerId: 'generic-220', settings: { printSpeed: 200 } });
  assert.equal(settings.printSpeed, 200);
  const switched = normalizePrintProfile({ printerId: 'missing', settings: { printSpeed: 200 } });
  assert.equal(switched.printerId, 'geeetech-m1');
  assert.equal(switched.settings.printSpeed, 120);
});

test('formats durations for the panel', () => {
  assert.equal(formatDuration(1126), '18 min');
  assert.equal(formatDuration(3 * 3600 + 5 * 60), '3 h 5 min');
  assert.equal(formatDuration(42), '42 s');
  assert.equal(formatDuration(null), '');
});

// ── Layer preview geometry ───────────────────────────────────────────────────
const toolpath = {
  segmentCount: 3,
  positions: new Float32Array([42.5, 42.5, 0.2, 62.5, 42.5, 0.2, 62.5, 42.5, 0.2, 62.5, 62.5, 0.2, 42.5, 42.5, 0.4, 62.5, 42.5, 0.4]),
  types: new Uint8Array([4, 4, 6]),
  layerEnds: new Uint32Array([2, 3]),
  layerZ: new Float32Array([0.2, 0.4]),
  typeNames: ['Unknown', 'Custom', 'Skirt/Brim', 'Perimeter', 'External perimeter', 'Overhang perimeter', 'Internal infill'],
};

test('the layer slider maps to a draw range', () => {
  assert.equal(drawCountForLayer(toolpath, 1), 4);
  assert.equal(drawCountForLayer(toolpath, 2), 6);
  assert.equal(drawCountForLayer(toolpath, 0), 4);
  assert.equal(drawCountForLayer(toolpath, Infinity), 6);
  assert.equal(drawCountForLayer(null, 1), 0);
  assert.deepEqual(listFeatureTypes(toolpath).map((feature) => feature.name), ['External perimeter', 'Internal infill']);
});

test('lays the layers over the model, wherever the model sits', () => {
  // A 20 mm cube modelled from the origin; the slicer put it at the bed centre.
  const modelBox = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(20, 20, 20));
  assert.deepEqual(slicePlacement(modelBox, [52.5, 52.5]), { offset: [-42.5, -42.5, 0], bedOrigin: [10, 10, 0] });

  const lines = createSlicePreview(toolpath, { modelBox, bedCenter: [52.5, 52.5] });
  assert.equal(lines.userData.forgeExcludeFromExport, true);
  lines.updateMatrixWorld(true);
  const corner = new THREE.Vector3().fromBufferAttribute(lines.geometry.getAttribute('position'), 3).applyMatrix4(lines.matrixWorld);
  // Slicer (62.5, 62.5, 0.2) is model (20, 20, 0.2), which is viewport (20, 0.2, -20).
  assert.deepEqual(corner.toArray().map((value) => Number(value.toFixed(3))), [20, 0.2, -20]);

  setSlicePreviewLayer(lines, 1);
  assert.equal(lines.geometry.drawRange.count, 4);
  assert.equal(createSlicePreview({ segmentCount: 0 }), null);
});
