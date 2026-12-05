// Print profile: a printer plus a short set of slice settings, as plain JSON.
// The main process turns it into the slicer's own config (electron/slicer-prusa.mjs).

const GEEETECH_M1_START = [
  'M104 S{first_layer_temperature[0]} ; set hotend temperature',
  'M140 S{first_layer_bed_temperature[0]} ; set bed temperature',
  'M109 S{first_layer_temperature[0]} ; wait for hotend temperature',
  'G92 E0 ; reset extruder',
  'G28 ; home all axes',
  'M107 ; fan off',
  'M300 S2500 P1000 ; beep',
  'G1 Z0.28 ; lift a little so the nozzle does not scratch the bed',
  'G92 E0',
  'G1 Y3 F2400 ; move to the purge line',
  'G1 X75 E40 F500 ; purge line',
  'G92 E0',
  'G1 Z2.0 F3000',
  'G1 X70 Y3 Z0.27 F3000 ; wipe',
  'G92 E0',
].join('\n');

const MARLIN_END = [
  'G91 ; relative positioning',
  'G1 E-2.5 F2700 ; retract',
  'G1 E-1.5 Z0.2 F2400 ; retract and raise',
  'G1 X5 Y5 F3000 ; move away',
  'G1 Z10 ; lift the head',
  'G90 ; absolute positioning',
  'G28 X Y ; home X and Y',
  'M106 S0 ; fan off',
  'M104 S0 ; hotend off',
  'M140 S0 ; bed off',
  'M84 X Y E ; motors off',
].join('\n');

const GENERIC_START = [
  'M140 S{first_layer_bed_temperature[0]} ; set bed temperature',
  'M104 S{first_layer_temperature[0]} ; set hotend temperature',
  'G28 ; home all axes',
  'M190 S{first_layer_bed_temperature[0]} ; wait for bed temperature',
  'M109 S{first_layer_temperature[0]} ; wait for hotend temperature',
  'G92 E0',
  'G1 Z2.0 F3000',
].join('\n');

// Values for the Geeetech M1 come from Cura's geeetech_M1 definition and its
// parents. They have not been proven by a real print yet.
export const PRINTERS = Object.freeze([
  Object.freeze({
    id: 'geeetech-m1',
    name: 'Geeetech M1',
    bedWidthMm: 105,
    bedDepthMm: 105,
    maxHeightMm: 95,
    nozzleMm: 0.4,
    filamentMm: 1.75,
    retractLengthMm: 2,
    retractSpeed: 40,
    travelSpeed: 200,
    maxNozzleTempC: 230,
    maxBedTempC: 60,
    firstLayerTempOffsetC: 5,
    startGcode: GEEETECH_M1_START,
    endGcode: MARLIN_END,
    defaults: Object.freeze({ printSpeed: 120, adhesion: 'brim', brimWidthMm: 2, nozzleTempC: 210, bedTempC: 60 }),
  }),
  Object.freeze({
    id: 'generic-220',
    name: 'Generic 220 × 220 (Marlin)',
    bedWidthMm: 220,
    bedDepthMm: 220,
    maxHeightMm: 250,
    nozzleMm: 0.4,
    filamentMm: 1.75,
    retractLengthMm: 5,
    retractSpeed: 40,
    travelSpeed: 150,
    maxNozzleTempC: 260,
    maxBedTempC: 100,
    firstLayerTempOffsetC: 0,
    startGcode: GENERIC_START,
    endGcode: MARLIN_END,
    defaults: Object.freeze({ printSpeed: 60, adhesion: 'skirt', brimWidthMm: 4, nozzleTempC: 210, bedTempC: 60 }),
  }),
]);

export const DEFAULT_PRINTER_ID = PRINTERS[0].id;

export const DEFAULT_PRINT_SETTINGS = Object.freeze({
  layerHeightMm: 0.2,
  perimeters: 2,
  infillPercent: 20,
  supports: false,
  adhesion: 'skirt',
  brimWidthMm: 4,
  nozzleTempC: 210,
  bedTempC: 60,
  printSpeed: 60,
});

export const ADHESION_OPTIONS = Object.freeze(['none', 'skirt', 'brim']);

// [min, max] per numeric setting; nozzle and bed maximums also follow the printer.
const LIMITS = Object.freeze({
  layerHeightMm: [0.05, 0.4],
  perimeters: [1, 10],
  infillPercent: [0, 100],
  brimWidthMm: [0, 20],
  nozzleTempC: [170, 300],
  bedTempC: [0, 120],
  printSpeed: [10, 300],
});

export function getPrinter(printerId) {
  return PRINTERS.find((printer) => printer.id === printerId) || PRINTERS[0];
}

export function defaultSettingsFor(printerId) {
  return { ...DEFAULT_PRINT_SETTINGS, ...getPrinter(printerId).defaults };
}

/**
 * Returns { printerId, printer, settings } with every value in range.
 * Unknown keys are dropped and out-of-range numbers are clamped, so a stored
 * profile from an older version can never reach the slicer unchecked.
 */
export function normalizePrintProfile(input = {}) {
  const printer = getPrinter(input?.printerId);
  const defaults = defaultSettingsFor(printer.id);
  const source = input?.printerId === printer.id && input?.settings && typeof input.settings === 'object' ? input.settings : {};
  const settings = { ...defaults };

  for (const [key, [min, limitMax]] of Object.entries(LIMITS)) {
    const max = key === 'nozzleTempC' ? Math.min(limitMax, printer.maxNozzleTempC)
      : key === 'bedTempC' ? Math.min(limitMax, printer.maxBedTempC)
      : key === 'layerHeightMm' ? Math.min(limitMax, Math.round(printer.nozzleMm * 80) / 100)
      : limitMax;
    const value = Number(source[key]);
    settings[key] = Number.isFinite(value) && source[key] !== '' && source[key] !== null && source[key] !== undefined
      ? Math.min(max, Math.max(min, value))
      : Math.min(max, defaults[key]);
  }
  settings.perimeters = Math.round(settings.perimeters);
  settings.infillPercent = Math.round(settings.infillPercent);
  settings.supports = source.supports === undefined ? defaults.supports : Boolean(source.supports);
  settings.adhesion = ADHESION_OPTIONS.includes(source.adhesion) ? source.adhesion : defaults.adhesion;

  const { defaults: _defaults, ...printerValues } = printer;
  return { printerId: printer.id, printer: printerValues, settings };
}

export function printBedFor(profile) {
  const printer = profile?.printer || getPrinter(profile?.printerId);
  return { widthMm: printer.bedWidthMm, depthMm: printer.bedDepthMm, heightMm: printer.maxHeightMm };
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (hours) return `${hours} h ${minutes} min`;
  if (minutes) return `${minutes} min`;
  return `${total} s`;
}
