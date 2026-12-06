// PrusaSlicer adapter: one config file in, G-code out, run as a separate
// process from the copy the user installed. The shape { id, name, detect,
// slice, openInApp } is what another engine's adapter would also provide.
import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import { spawn as defaultSpawn } from 'child_process';
import { resolvePrusaSlicerLaunch } from './slicer-bin.mjs';
import { createToolpathParser } from './gcode-toolpath.mjs';

export const SLICE_TIMEOUT_MS = 10 * 60 * 1000;

const number = (value, fallback, min, max) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
};
const round = (value, digits = 3) => Number(value.toFixed(digits));
// Config values are one line each; G-code blocks keep their lines as "\n".
const oneLine = (value) => String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
const gcodeBlock = (value) => String(value ?? '').replace(/\r\n?/g, '\n').replace(/\\/g, '\\\\').replace(/\n/g, '\\n');

/**
 * Builds the PrusaSlicer config for a print profile. The profile comes from the
 * renderer, so every value is read defensively and clamped here as well.
 */
export function buildPrusaConfig(profile = {}) {
  const printer = profile.printer || {};
  const settings = profile.settings || {};
  const width = number(printer.bedWidthMm, 220, 10, 10000);
  const depth = number(printer.bedDepthMm, 220, 10, 10000);
  const nozzle = number(printer.nozzleMm, 0.4, 0.1, 2);
  const layer = number(settings.layerHeightMm, 0.2, 0.04, nozzle);
  const speed = number(settings.printSpeed, 60, 5, 500);
  const nozzleTemp = number(settings.nozzleTempC, 210, 150, number(printer.maxNozzleTempC, 300, 150, 500));
  const bedTemp = number(settings.bedTempC, 60, 0, number(printer.maxBedTempC, 120, 0, 200));
  const firstLayerTemp = Math.min(nozzleTemp + number(printer.firstLayerTempOffsetC, 0, 0, 30), number(printer.maxNozzleTempC, 300, 150, 500));
  const adhesion = ['none', 'skirt', 'brim'].includes(settings.adhesion) ? settings.adhesion : 'skirt';
  const solidLayers = Math.max(3, Math.ceil(0.8 / layer));

  const entries = {
    printer_technology: 'FFF',
    gcode_flavor: 'marlin',
    // Text G-code, so the layer preview can read it.
    binary_gcode: 0,
    gcode_comments: 0,
    bed_shape: `0x0,${width}x0,${width}x${depth},0x${depth}`,
    max_print_height: number(printer.maxHeightMm, 250, 10, 10000),
    nozzle_diameter: nozzle,
    filament_diameter: number(printer.filamentMm, 1.75, 1, 4),
    filament_density: number(settings.filamentDensity, 1.24, 0.1, 20),
    filament_type: oneLine(settings.filamentType || 'PLA') || 'PLA',
    use_relative_e_distances: 0,
    retract_length: number(printer.retractLengthMm, 2, 0, 20),
    retract_speed: number(printer.retractSpeed, 40, 1, 200),
    start_gcode: gcodeBlock(printer.startGcode),
    end_gcode: gcodeBlock(printer.endGcode),
    layer_height: layer,
    first_layer_height: number(settings.firstLayerHeightMm, layer, 0.04, nozzle),
    perimeters: Math.round(number(settings.perimeters, 2, 1, 20)),
    top_solid_layers: solidLayers,
    bottom_solid_layers: solidLayers,
    fill_density: `${Math.round(number(settings.infillPercent, 20, 0, 100))}%`,
    fill_pattern: 'grid',
    extrusion_width: nozzle,
    perimeter_speed: round(speed * 2 / 3, 1),
    external_perimeter_speed: round(speed * 5 / 12, 1),
    infill_speed: speed,
    solid_infill_speed: speed,
    top_solid_infill_speed: round(speed / 2, 1),
    travel_speed: number(printer.travelSpeed, 150, 10, 1000),
    first_layer_speed: number(settings.firstLayerSpeed, 25, 5, 200),
    skirts: adhesion === 'skirt' ? 1 : 0,
    brim_width: adhesion === 'brim' ? number(settings.brimWidthMm, 4, 0, 50) : 0,
    support_material: settings.supports ? 1 : 0,
    support_material_auto: 1,
    temperature: nozzleTemp,
    first_layer_temperature: firstLayerTemp,
    bed_temperature: bedTemp,
    first_layer_bed_temperature: bedTemp,
  };

  const header = [
    `# ${oneLine(printer.name) || 'Printer'}: PrusaSlicer config written by Forge3D.`,
    '# Bed origin is the front-left corner.',
  ];
  return {
    text: [...header, ...Object.entries(entries).map(([key, value]) => `${key} = ${value}`), ''].join('\n'),
    bedCenter: [round(width / 2), round(depth / 2)],
    bed: { widthMm: width, depthMm: depth, heightMm: entries.max_print_height },
  };
}

export function buildSliceArgs({ configPath, stlPath, outputPath, bedCenter }) {
  return [
    '--export-gcode',
    '--load', configPath,
    '--center', `${bedCenter[0]},${bedCenter[1]}`,
    '--output', outputPath,
    stlPath,
  ];
}

/** "1h 2m 3s" / "18m 46s" / "2d 1h 0m 5s" to seconds. */
export function parseDuration(text) {
  let seconds = 0;
  let matched = false;
  for (const [, amount, unit] of String(text || '').matchAll(/(\d+)\s*([dhms])/g)) {
    matched = true;
    seconds += Number(amount) * { d: 86400, h: 3600, m: 60, s: 1 }[unit];
  }
  return matched ? seconds : null;
}

/** Reads the summary comments PrusaSlicer writes near the end of the file. */
export function parseSliceStats(gcodeTail) {
  const read = (pattern) => {
    const match = String(gcodeTail || '').match(pattern);
    return match ? match[1].trim() : null;
  };
  const numeric = (pattern) => {
    const value = Number.parseFloat(read(pattern));
    return Number.isFinite(value) ? value : null;
  };
  const printTime = read(/^; estimated printing time \(normal mode\) = (.+)$/m);
  return {
    filamentMm: numeric(/^; filament used \[mm\] = (.+)$/m),
    filamentCm3: numeric(/^; filament used \[cm3\] = (.+)$/m),
    filamentGrams: numeric(/^; total filament used \[g\] = (.+)$/m) ?? numeric(/^; filament used \[g\] = (.+)$/m),
    printTime,
    printTimeSeconds: parseDuration(printTime),
    firstLayerTime: read(/^; estimated first layer printing time \(normal mode\) = (.+)$/m),
  };
}

/** Progress lines on stdout look like "20 => Generating perimeters". */
export function parseProgressLine(line) {
  const match = String(line || '').match(/^\s*(\d{1,3})\s*=>\s*(.+?)\s*$/);
  return match ? { percent: Math.min(100, Number(match[1])), label: match[2] } : null;
}

/** Warnings arrive on stderr as "print warning: ..." blocks. */
export function parseWarnings(stderr) {
  return String(stderr || '')
    .split(/^print warning:\s*/m)
    .slice(1)
    .map((block) => block.split(/\n\s*\n/).map((part) => part.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean).join(' '))
    .filter(Boolean);
}

async function readTail(filePath, bytes = 96 * 1024) {
  const handle = await fs.open(filePath, 'r');
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, bytes);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    return buffer.toString('utf8');
  } finally {
    await handle.close();
  }
}

/** The summary sits just before the embedded config, which can be long. */
async function readStats(gcodePath) {
  let tail = await readTail(gcodePath);
  if (!/^; estimated printing time/m.test(tail)) tail = await readTail(gcodePath, 2 * 1024 * 1024);
  return parseSliceStats(tail);
}

export async function readToolpath(gcodePath) {
  const parser = createToolpathParser();
  for await (const chunk of fsSync.createReadStream(gcodePath, { encoding: 'utf8' })) parser.push(chunk);
  return parser.finish();
}

/**
 * Slices one STL. Resolves { gcodePath, configPath, stats, toolpath, warnings,
 * command }; rejects with an Error whose message is fit to show the user.
 * onChild receives the process so the caller can cancel it.
 */
export async function slice({
  launch,
  profile,
  stlPath,
  workDir,
  env = process.env,
  spawn = defaultSpawn,
  onProgress = () => {},
  onChild = () => {},
  timeoutMs = SLICE_TIMEOUT_MS,
} = {}) {
  if (!launch?.command) throw new Error(launch?.message || 'PrusaSlicer not found.');
  const config = buildPrusaConfig(profile);
  const configPath = path.join(workDir, 'forge3d-slice.ini');
  const gcodePath = path.join(workDir, 'forge3d-slice.gcode');
  await fs.mkdir(workDir, { recursive: true });
  await fs.writeFile(configPath, config.text, 'utf8');
  await fs.unlink(gcodePath).catch(() => {});

  const args = buildSliceArgs({ configPath, stlPath, outputPath: gcodePath, bedCenter: config.bedCenter });
  const command = `"${launch.command}" ${args.map((entry) => `"${entry}"`).join(' ')}`;
  const startedAt = Date.now();

  const { code, stdout, stderr, state } = await new Promise((resolve, reject) => {
    const child = spawn(launch.command, args, { cwd: workDir, env, windowsHide: true });
    const state = { cancelled: false, timedOut: false };
    onChild({ child, cancel: () => { state.cancelled = true; try { child.kill(); } catch (_) {} } });
    let stdout = '';
    let stderr = '';
    let lineBuffer = '';
    const timer = setTimeout(() => { state.timedOut = true; try { child.kill(); } catch (_) {} }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      stdout += text;
      lineBuffer += text;
      const lines = lineBuffer.split(/\r?\n/);
      lineBuffer = lines.pop();
      for (const line of lines) {
        const progress = parseProgressLine(line);
        if (progress) onProgress({ ...progress, elapsedMs: Date.now() - startedAt });
      }
    });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', (err) => { clearTimeout(timer); reject(new Error(`PrusaSlicer could not be started: ${err.message}`)); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr, state }); });
  });

  if (state.cancelled) throw Object.assign(new Error('Slicing cancelled.'), { cancelled: true });
  if (state.timedOut) throw new Error(`PrusaSlicer timed out after ${Math.round(timeoutMs / 1000)}s.`);

  // PrusaSlicer exits 0 even when it refuses to slice (for example a part
  // larger than the bed), so success is judged by the output file.
  const produced = await fs.stat(gcodePath).then((stat) => stat.size > 0, () => false);
  if (code !== 0 || !produced) {
    const said = [stderr, stdout]
      .join('\n')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !parseProgressLine(line) && !/^Slicing result exported/.test(line));
    const reason = said.find((line) => /outside of the print volume/i.test(line))
      ? 'The model does not fit on this printer\'s bed.'
      : said.slice(-4).join(' ') || `PrusaSlicer exited with code ${code}.`;
    throw Object.assign(new Error(reason), { stdout, stderr, command });
  }

  const [stats, toolpath, gcodeBytes] = await Promise.all([
    readStats(gcodePath),
    readToolpath(gcodePath),
    fs.stat(gcodePath).then((stat) => stat.size),
  ]);
  return {
    gcodePath,
    configPath,
    gcodeBytes,
    command,
    elapsedMs: Date.now() - startedAt,
    bed: config.bed,
    bedCenter: config.bedCenter,
    stats: { ...stats, layerCount: toolpath.layerEnds.length },
    toolpath,
    warnings: parseWarnings(stderr),
  };
}

/** Fallback: hand the model to the PrusaSlicer window and let the user slice there. */
export function openInApp({ launch, stlPath, platform = process.platform, spawn = defaultSpawn } = {}) {
  if (!launch?.command) throw new Error(launch?.message || 'PrusaSlicer not found.');
  // The Windows console build would hold a terminal open; its sibling is the GUI.
  const command = platform === 'win32'
    ? launch.command.replace(/prusa-slicer-console\.exe$/i, 'prusa-slicer.exe')
    : launch.command;
  const child = spawn(command, [stlPath], { detached: true, stdio: 'ignore', windowsHide: false });
  child.on('error', () => {});
  child.unref();
  return { command };
}

export const prusaSlicerAdapter = Object.freeze({
  id: 'prusaslicer',
  name: 'PrusaSlicer',
  detect: (options) => resolvePrusaSlicerLaunch(options),
  slice,
  openInApp,
});
