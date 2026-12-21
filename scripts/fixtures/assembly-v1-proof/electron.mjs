import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { app, BrowserWindow, dialog } from 'electron';
import { parseSTL } from '../../../src/forge3d/stl-parser.js';

const workRoot = process.env.FORGE3D_PROOF_WORK_ROOT;
const screenshotDir = process.env.FORGE3D_PROOF_SCREENSHOT_DIR || '';
assert.ok(workRoot, 'FORGE3D_PROOF_WORK_ROOT is required');

const dialogQueues = {
  open: [],
  save: [],
  message: [],
};

dialog.showOpenDialog = async (...args) => {
  const next = dialogQueues.open.shift();
  if (!next) throw new Error(`Unexpected showOpenDialog call: ${JSON.stringify(args)}`);
  return next;
};

dialog.showSaveDialog = async (...args) => {
  const next = dialogQueues.save.shift();
  if (!next) throw new Error(`Unexpected showSaveDialog call: ${JSON.stringify(args)}`);
  return next;
};

dialog.showMessageBox = async (...args) => {
  const next = dialogQueues.message.shift();
  if (!next) throw new Error(`Unexpected showMessageBox call: ${JSON.stringify(args)}`);
  return next;
};

function queueOpen(filePath) {
  dialogQueues.open.push({ canceled: false, filePaths: [filePath] });
}

function queueSave(filePath) {
  dialogQueues.save.push({ canceled: false, filePath });
}

// Build a clean, outward-wound, watertight binary Z-up STL box [0, sx] x [0, sy] x [0, sz].
function buildBoxStlZUp(sx, sy, sz) {
  const faces = [
    // bottom (z = 0, normal 0, 0, -1)
    [[0, 0, -1], [0, 0, 0], [0, sy, 0], [sx, sy, 0]],
    [[0, 0, -1], [0, 0, 0], [sx, sy, 0], [sx, 0, 0]],
    // top (z = sz, normal 0, 0, 1)
    [[0, 0, 1], [0, 0, sz], [sx, 0, sz], [sx, sy, sz]],
    [[0, 0, 1], [0, 0, sz], [sx, sy, sz], [0, sy, sz]],
    // front (y = 0, normal 0, -1, 0)
    [[0, -1, 0], [0, 0, 0], [sx, 0, 0], [sx, 0, sz]],
    [[0, -1, 0], [0, 0, 0], [sx, 0, sz], [0, 0, sz]],
    // back (y = sy, normal 0, 1, 0)
    [[0, 1, 0], [0, sy, 0], [0, sy, sz], [sx, sy, sz]],
    [[0, 1, 0], [0, sy, 0], [sx, sy, sz], [sx, sy, 0]],
    // left (x = 0, normal -1, 0, 0)
    [[-1, 0, 0], [0, 0, 0], [0, 0, sz], [0, sy, sz]],
    [[-1, 0, 0], [0, 0, 0], [0, sy, sz], [0, sy, 0]],
    // right (x = sx, normal 1, 0, 0)
    [[1, 0, 0], [sx, 0, 0], [sx, sy, 0], [sx, sy, sz]],
    [[1, 0, 0], [sx, 0, 0], [sx, sy, sz], [sx, 0, sz]],
  ];
  const buffer = Buffer.alloc(84 + faces.length * 50);
  buffer.write('Forge3D Z-up box fixture', 0, 'ascii');
  buffer.writeUInt32LE(faces.length, 80);
  faces.forEach(([n, a, b, c], index) => {
    let offset = 84 + index * 50;
    for (const value of [...n, ...a, ...b, ...c]) {
      buffer.writeFloatLE(value, offset);
      offset += 4;
    }
  });
  return buffer;
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function approx(actual, expected, label, tolerance = 0.06) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: expected ${expected} (±${tolerance}), got ${actual}`,
  );
}

// Import the real Forge3D Electron main process after dialog overrides are installed.
await import('../../../electron/main.mjs');

async function getMainWindow() {
  for (let i = 0; i < 200; i += 1) {
    const win = BrowserWindow.getAllWindows()[0];
    if (win && !win.isDestroyed()) return win;
    await pause(50);
  }
  throw new Error('Timed out waiting for Forge3D BrowserWindow');
}

async function runProof() {
  const checks = [];
  const screenshots = [];
  let win;

  try {
    win = await getMainWindow();
    if (win.webContents.isLoadingMainFrame()) {
      await new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
    }

    const consoleErrors = [];
    win.webContents.on('console-message', (_event, level, message) => {
      if (level >= 3) consoleErrors.push(message);
    });

    const evalJS = (source) => win.webContents.executeJavaScript(source, true);

    const waitFor = async (predicateJs, label, timeoutMs = 25_000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const value = await evalJS(predicateJs);
        if (value) return value;
        await pause(100);
      }
      const debugSnapshot = await evalJS(`({
        text: document.body?.innerText?.slice(0, 1200) || '',
        buttons: Array.from(document.querySelectorAll('button')).map((b) => ({ text: b.textContent?.trim(), title: b.title, disabled: b.disabled })).slice(0, 40),
      })`).catch(() => null);
      throw new Error(`Timed out waiting for ${label}. Snapshot: ${JSON.stringify(debugSnapshot)}`);
    };

    const clickButton = async (labelOrMatch) => {
      const clicked = await evalJS(`(() => {
        const target = ${JSON.stringify(labelOrMatch)};
        const buttons = Array.from(document.querySelectorAll('button'));
        const btn = buttons.find((el) => {
          const text = (el.textContent || '').trim();
          const title = (el.title || '').trim();
          const aria = (el.getAttribute('aria-label') || '').trim();
          if (target.exact) return text === target.exact || title === target.exact || aria === target.exact;
          if (target.prefix) return text.startsWith(target.prefix);
          if (target.selector) return el.matches(target.selector);
          return false;
        });
        if (!btn || btn.disabled) return { ok: false, found: Boolean(btn), disabled: Boolean(btn?.disabled) };
        btn.click();
        return { ok: true, text: (btn.textContent || '').trim() };
      })()`);
      assert.equal(clicked.ok, true, `Failed to click button ${JSON.stringify(labelOrMatch)}: ${JSON.stringify(clicked)}`);
      return clicked;
    };

    const setInspectorNumber = async (labelText, value) => {
      const updated = await evalJS(`(() => {
        const labels = Array.from(document.querySelectorAll('label'));
        const match = labels.find((label) => {
          const span = label.querySelector('span');
          return span && span.textContent.trim().toUpperCase() === ${JSON.stringify(labelText.toUpperCase())};
        });
        if (!match) return { ok: false, reason: 'label-not-found' };
        const input = match.querySelector('input[type="number"]');
        if (!input || input.disabled) return { ok: false, reason: input ? 'disabled' : 'input-not-found' };
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(input, String(${JSON.stringify(value)}));
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return { ok: true, value: input.value };
      })()`);
      assert.equal(updated.ok, true, `Failed to set inspector field "${labelText}" = ${value}: ${JSON.stringify(updated)}`);
    };

    const readInspector = () => evalJS(`(() => {
      const readNumber = (labelText) => {
        const labels = Array.from(document.querySelectorAll('label'));
        const match = labels.find((l) => l.querySelector('span')?.textContent.trim().toUpperCase() === labelText.toUpperCase());
        const input = match?.querySelector('input[type="number"]');
        return input ? Number(input.value) : null;
      };
      const metrics = {};
      for (const div of Array.from(document.querySelectorAll('div'))) {
        const spans = Array.from(div.children).filter((c) => c.tagName === 'SPAN');
        if (spans.length === 2) {
          const k = spans[0].textContent.trim();
          const v = spans[1].textContent.trim();
          if (['Width', 'Height', 'Depth', 'Floor Distance'].includes(k)) {
            metrics[k] = Number.parseFloat(v);
          }
        }
      }
      const refreshBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Refresh Geometry');
      const rebuildBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Rebuild Part');
      const locateBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Locate…');
      const sidebarCards = Array.from(document.querySelectorAll('button'))
        .filter((b) => b.querySelector('span') && b.parentElement?.querySelector('button[title="Hide part"], button[title="Show part"]'))
        .map((b) => ({
          name: b.querySelector('span')?.textContent.trim(),
          badges: Array.from(b.querySelectorAll('div span')).map((s) => s.textContent.trim()),
          locked: Boolean(b.parentElement.querySelector('button[title="Unlock part"]')),
          hidden: Boolean(b.parentElement.querySelector('button[title="Show part"]')),
        }));
      return {
        bodyText: document.body.innerText,
        position: [readNumber('X'), readNumber('Y'), readNumber('Z')],
        rotation: [readNumber('Rot X'), readNumber('Rot Y'), readNumber('Rot Z')],
        scale: [readNumber('Scale X'), readNumber('Scale Y'), readNumber('Scale Z')],
        metrics,
        refreshButton: refreshBtn ? { disabled: refreshBtn.disabled, hint: refreshBtn.nextElementSibling?.textContent?.trim() || '' } : null,
        rebuildButton: rebuildBtn ? { disabled: rebuildBtn.disabled, text: rebuildBtn.textContent.trim() } : null,
        locateButton: locateBtn ? { disabled: locateBtn.disabled } : null,
        parts: sidebarCards,
      };
    })()`);

    const selectPartInSidebar = async (partName) => {
      const ok = await evalJS(`(() => {
        const btn = Array.from(document.querySelectorAll('button')).find(
          (b) => b.querySelector('span')?.textContent.trim() === ${JSON.stringify(partName)}
            && b.parentElement?.querySelector('button[title="Hide part"], button[title="Show part"]'),
        );
        if (!btn) return false;
        btn.click();
        return true;
      })()`);
      assert.equal(ok, true, `Could not select part "${partName}" in Assembly sidebar`);
      await waitFor(
        `Array.from(document.querySelectorAll('div')).some((d) => d.style.fontSize === '18px' && d.textContent.trim() === ${JSON.stringify(partName)})`,
        `Inspector selected "${partName}"`,
      );
    };

    const togglePartLock = async (partName) => {
      const ok = await evalJS(`(() => {
        const cardBtn = Array.from(document.querySelectorAll('button')).find(
          (b) => b.querySelector('span')?.textContent.trim() === ${JSON.stringify(partName)}
            && b.parentElement?.querySelector('button[title="Hide part"], button[title="Show part"]'),
        );
        const lockBtn = cardBtn?.parentElement?.querySelector('button[title="Lock part"], button[title="Unlock part"]');
        if (!lockBtn) return false;
        lockBtn.click();
        return true;
      })()`);
      assert.equal(ok, true, `Could not toggle lock on "${partName}"`);
    };

    const deletePartInSidebar = async (partName) => {
      const ok = await evalJS(`(() => {
        const cardBtn = Array.from(document.querySelectorAll('button')).find(
          (b) => b.querySelector('span')?.textContent.trim() === ${JSON.stringify(partName)}
            && b.parentElement?.querySelector('button[title="Hide part"], button[title="Show part"]'),
        );
        const delBtn = Array.from(cardBtn?.parentElement?.querySelectorAll('button') || []).find((b) => b.textContent.trim() === 'Delete');
        if (!delBtn || delBtn.disabled) return false;
        delBtn.click();
        return true;
      })()`);
      assert.equal(ok, true, `Could not delete "${partName}"`);
    };

    const setAutoRebuild = async (enabled) => {
      const ok = await evalJS(`(() => {
        const label = Array.from(document.querySelectorAll('label')).find((l) => l.textContent.trim() === 'Auto-rebuild');
        const cb = label?.querySelector('input[type="checkbox"]');
        if (!cb) return false;
        if (cb.checked !== ${JSON.stringify(enabled)}) cb.click();
        return cb.checked === ${JSON.stringify(enabled)};
      })()`);
      assert.equal(ok, true, `Could not set Auto-rebuild=${enabled}`);
    };

    const captureScreenshot = async (filename) => {
      if (!screenshotDir) return;
      await pause(350);
      await evalJS('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
      const image = await win.webContents.capturePage();
      assert.equal(image.isEmpty(), false, `Screenshot ${filename} was empty`);
      const png = image.toPNG();
      const target = path.join(screenshotDir, filename);
      await fs.mkdir(screenshotDir, { recursive: true });
      await fs.writeFile(target, png);
      const { width, height } = image.getSize();
      screenshots.push({ filename, path: target, width, height, bytes: png.length });
    };

    // Wait for Forge3D toolbar to mount on the fresh isolated profile.
    await waitFor(
      `Boolean(document.querySelector('button[role="tab"]') && document.querySelector('button[aria-label="Open"]'))`,
      'Forge3D toolbar mounted',
    );
    checks.push('Headless Electron booted production dist/index.html with isolated userData');

    // ── Gate 1 (#17): Active-render cross-document refresh guard & placement preservation ──
    const designDir = path.join(workRoot, 'design-guard');
    await fs.mkdir(designDir, { recursive: true });
    const designAPath = path.join(designDir, 'design-a.scad');
    const designBPath = path.join(designDir, 'design-b.scad');
    const guardProjectPath = path.join(designDir, 'guard.forge3d');
    await fs.writeFile(designAPath, 'cube([10, 10, 10]);\n');
    await fs.writeFile(designBPath, 'cube([30, 30, 30]);\n');

    queueOpen(designAPath);
    await clickButton({ exact: 'Open' });
    await waitFor(
      `document.body.innerText.includes('design-a.scad') && !Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Assembly')?.disabled`,
      'design-a.scad opened and rendered',
    );
    await clickButton({ exact: 'Assembly' });
    await waitFor(
      `document.body.innerText.toUpperCase().includes('ASSEMBLY PARTS') && document.body.innerText.includes('design-a')`,
      'entered Assembly Mode with design-a',
    );
    await setInspectorNumber('Y', 12);
    await waitFor(`(() => {
      const l = Array.from(document.querySelectorAll('label')).find((x) => x.querySelector('span')?.textContent.trim() === 'Y');
      return Number(l?.querySelector('input')?.value) === 12;
    })()`, 'design-a moved to Y=12');

    // Save guard.forge3d with elevated design-a, then open unrelated design-b.scad in Design Mode.
    queueSave(guardProjectPath);
    await clickButton({ prefix: 'Save Scene' });
    await waitFor(
      `!Array.from(document.querySelectorAll('button')).some((b) => b.textContent.trim() === 'Save Scene *')`,
      'saved guard.forge3d',
    );
    await fs.access(guardProjectPath);

    await clickButton({ exact: 'Design' });
    await waitFor(`Boolean(document.querySelector('button[aria-label="Open"]'))`, 'returned to Design Mode');
    queueOpen(designBPath);
    await clickButton({ exact: 'Open' });
    await waitFor(
      `document.body.innerText.includes('design-b.scad') && !Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Assembly')?.disabled`,
      'design-b.scad opened and rendered',
    );
    await clickButton({ exact: 'Assembly' });
    await waitFor(
      `document.body.innerText.toUpperCase().includes('ASSEMBLY PARTS') && document.body.innerText.includes('design-b')`,
      'entered Assembly Mode with design-b',
    );

    // Reopen guard.forge3d while design-b.scad is the active Design document.
    // Unsaved design-b in Assembly triggers confirmAssemblyDiscard -> choose Discard (button index 1).
    dialogQueues.message.push({ response: 1 });
    queueOpen(guardProjectPath);
    await clickButton({ exact: 'Open Scene' });
    await waitFor(
      `Array.from(document.querySelectorAll('div')).some((d) => d.style.fontSize === '18px' && d.textContent.trim() === 'design-a') && document.body.innerText.includes('Open the original source design before refreshing')`,
      'reopened guard.forge3d with design-a selected',
    );
    const crossDocGuard = await readInspector();
    assert.equal(crossDocGuard.refreshButton?.disabled, true, 'Refresh Geometry must be disabled for unrelated open design-b.scad');
    assert.match(crossDocGuard.refreshButton?.hint || '', /Open the original source design before refreshing/);
    assert.deepEqual(crossDocGuard.position, [-5, 12, 5], 'elevated design-a placement preserved');
    approx(crossDocGuard.metrics.Width, 10, 'design-a geometry not overwritten by design-b');
    checks.push('Verified cross-document active-render refresh guard in live Electron (design-b cannot overwrite design-a)');

    // Reset to a fresh Assembly session (no saved assemblyScenePath) for the two-external-source proof.
    await clickButton({ exact: 'Design' });
    await waitFor(`Boolean(document.querySelector('button[aria-label="Open"]'))`, 'returned to Design Mode for fresh assembly');
    queueOpen(designAPath);
    await clickButton({ exact: 'Open' });
    await waitFor(
      `Boolean(document.querySelector('header span[title="design-a.scad"]')) && !Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Assembly')?.disabled`,
      'design-a.scad ready for fresh assembly',
    );
    await clickButton({ exact: 'Assembly' });
    await waitFor(
      `document.body.innerText.toUpperCase().includes('ASSEMBLY PARTS') && document.body.innerText.includes('design-a')`,
      'entered fresh Assembly Mode',
    );

    // ── Gate 2 (#6 & #17): Import two external source files (.scad with include + .stl) ──
    const projectA = path.join(workRoot, 'project-a');
    await fs.mkdir(path.join(projectA, 'lib'), { recursive: true });
    await fs.mkdir(path.join(projectA, 'parts'), { recursive: true });
    const dimsPath = path.join(projectA, 'lib', 'dims.scad');
    const platePath = path.join(projectA, 'parts', 'plate.scad');
    const bossPath = path.join(projectA, 'parts', 'boss.stl');
    const originalDims = 'base_w = 20;\n';
    const originalPlate = 'include <../lib/dims.scad>\ncube([base_w, 12, 4]);\n';
    const originalBossStl = buildBoxStlZUp(6, 6, 8);
    await fs.writeFile(dimsPath, originalDims);
    await fs.writeFile(platePath, originalPlate);
    await fs.writeFile(bossPath, originalBossStl);

    queueOpen(platePath);
    await clickButton({ exact: 'Add SCAD File' });
    await waitFor(
      `Array.from(document.querySelectorAll('div')).some((d) => d.style.fontSize === '18px' && d.textContent.trim() === 'plate')`,
      'plate.scad imported via native OpenSCAD',
    );

    queueOpen(bossPath);
    await clickButton({ exact: 'Add STL' });
    await waitFor(
      `Array.from(document.querySelectorAll('div')).some((d) => d.style.fontSize === '18px' && d.textContent.trim() === 'boss')`,
      'boss.stl imported',
    );

    // Remove the temporary design-a part so the assembly holds our two external source parts.
    await deletePartInSidebar('design-a');
    await waitFor(`!Array.from(document.querySelectorAll('button')).some((b) => b.querySelector('span')?.textContent.trim() === 'design-a' && b.parentElement?.querySelector('button[title="Hide part"], button[title="Show part"]'))`, 'design-a removed');
    const afterImport = await readInspector();
    assert.deepEqual(afterImport.parts.map((p) => p.name), ['plate', 'boss']);

    // Verify active-render cross-document protection on an imported design-a.scad part too?
    // Even better: check plate and boss initial dimensions before transform.
    await selectPartInSidebar('plate');
    const plateInitial = await readInspector();
    approx(plateInitial.metrics.Width, 20, 'plate initial width');
    approx(plateInitial.metrics.Height, 4, 'plate initial height');
    approx(plateInitial.metrics.Depth, 12, 'plate initial depth');

    await selectPartInSidebar('boss');
    const bossInitial = await readInspector();
    approx(bossInitial.metrics.Width, 6, 'boss initial width');
    approx(bossInitial.metrics.Height, 8, 'boss initial height');
    approx(bossInitial.metrics.Depth, 6, 'boss initial depth');
    checks.push('Imported external plate.scad (with include <../lib/dims.scad>) and boss.stl into Assembly Mode');

    // ── Gate 3: Transform both parts (position, rotation, AND non-uniform scale) ──
    await selectPartInSidebar('plate');
    await setInspectorNumber('X', 10);
    await setInspectorNumber('Y', 5);
    await setInspectorNumber('Z', -4);
    await setInspectorNumber('Rot Y', 90);
    await setInspectorNumber('Scale Y', 2);
    await waitFor(`(() => {
      const l = Array.from(document.querySelectorAll('label')).find((x) => x.querySelector('span')?.textContent.trim() === 'Scale Y');
      return Number(l?.querySelector('input')?.value) === 2;
    })()`, 'plate Scale Y=2');

    const plateTransformed = await readInspector();
    assert.deepEqual(plateTransformed.position, [10, 5, -4]);
    assert.deepEqual(plateTransformed.rotation, [0, 90, 0]);
    assert.deepEqual(plateTransformed.scale, [1, 2, 1]);
    approx(plateTransformed.metrics.Width, 12, 'plate transformed width');
    approx(plateTransformed.metrics.Height, 8, 'plate transformed height');
    approx(plateTransformed.metrics.Depth, 20, 'plate transformed depth');
    approx(plateTransformed.metrics['Floor Distance'], 5, 'plate floor distance');

    await selectPartInSidebar('boss');
    await setInspectorNumber('X', 4);
    await setInspectorNumber('Y', 7);
    await setInspectorNumber('Z', -6);
    await setInspectorNumber('Scale X', 2);
    await setInspectorNumber('Scale Z', 1.5);
    await waitFor(`(() => {
      const l = Array.from(document.querySelectorAll('label')).find((x) => x.querySelector('span')?.textContent.trim() === 'Scale Z');
      return Number(l?.querySelector('input')?.value) === 1.5;
    })()`, 'boss Scale Z=1.5');

    const bossTransformed = await readInspector();
    assert.deepEqual(bossTransformed.position, [4, 7, -6]);
    assert.deepEqual(bossTransformed.rotation, [0, 0, 0]);
    assert.deepEqual(bossTransformed.scale, [2, 1, 1.5]);
    approx(bossTransformed.metrics.Width, 12, 'boss transformed width');
    approx(bossTransformed.metrics.Height, 8, 'boss transformed height');
    approx(bossTransformed.metrics.Depth, 9, 'boss transformed depth');
    approx(bossTransformed.metrics['Floor Distance'], 7, 'boss floor distance');
    await captureScreenshot('01-transformed-assembly.png');
    checks.push('Applied position, rotation, and non-uniform scale to both external parts in Assembly Inspector');

    // ── Gate 4: Save version 2 .forge3d project ──
    const projectAPath = path.join(projectA, 'rig.forge3d');
    queueSave(projectAPath);
    await clickButton({ prefix: 'Save Scene' });
    await waitFor(`document.body.innerText.includes('Saved rig.forge3d')`, 'Saved rig.forge3d');

    const savedDoc = JSON.parse(await fs.readFile(projectAPath, 'utf8'));
    assert.equal(savedDoc.format, 'forge3d.assembly');
    assert.equal(savedDoc.version, 2);
    assert.equal(savedDoc.parts.length, 2);
    assert.deepEqual(savedDoc.parts[0].source, { kind: 'scad', path: 'parts/plate.scad' });
    assert.deepEqual(savedDoc.parts[1].source, { kind: 'stl', path: 'parts/boss.stl' });
    assert.deepEqual(Object.keys(savedDoc.parts[0].build.sources).sort(), ['lib/dims.scad', 'parts/plate.scad']);
    assert.deepEqual(Object.keys(savedDoc.parts[1].build.sources).sort(), ['parts/boss.stl']);
    assert.equal(await fs.readFile(dimsPath, 'utf8'), originalDims, 'dims.scad untouched');
    assert.equal(await fs.readFile(platePath, 'utf8'), originalPlate, 'plate.scad untouched');
    assert.equal(Buffer.compare(await fs.readFile(bossPath), originalBossStl), 0, 'boss.stl untouched');
    const cacheFiles = await fs.readdir(path.join(projectA, '.forge3d-cache'));
    assert.ok(cacheFiles.includes('.gitignore'));
    assert.ok(cacheFiles.includes(`${savedDoc.parts[0].build.lastGood}.stl`));
    assert.ok(cacheFiles.includes(`${savedDoc.parts[1].build.lastGood}.stl`));
    checks.push('Saved version 2 .forge3d project with relative paths, dependency hashes, and .forge3d-cache without modifying source files');

    // ── Gate 5: Reopen from a RELOCATED/PORTABLE folder ──
    const projectB = path.join(workRoot, 'relocated-folder', 'project-b');
    await fs.mkdir(path.dirname(projectB), { recursive: true });
    await fs.cp(projectA, projectB, { recursive: true });
    const projectBPath = path.join(projectB, 'rig.forge3d');
    const dimsBPath = path.join(projectB, 'lib', 'dims.scad');
    const plateBPath = path.join(projectB, 'parts', 'plate.scad');
    const bossBPath = path.join(projectB, 'parts', 'boss.stl');

    queueOpen(projectBPath);
    await clickButton({ exact: 'Open Scene' });
    await waitFor(
      `document.body.innerText.includes(${JSON.stringify(plateBPath)})`,
      'Opened relocated rig.forge3d',
    );
    await pause(250);

    await selectPartInSidebar('plate');
    const plateReopened = await readInspector();
    assert.deepEqual(plateReopened.position, [10, 5, -4]);
    assert.deepEqual(plateReopened.rotation, [0, 90, 0]);
    assert.deepEqual(plateReopened.scale, [1, 2, 1]);
    approx(plateReopened.metrics.Width, 12, 'relocated plate width');
    approx(plateReopened.metrics.Height, 8, 'relocated plate height');
    approx(plateReopened.metrics.Depth, 20, 'relocated plate depth');
    assert.ok(plateReopened.bodyText.includes(plateBPath), 'plate source path resolved to relocated folder');
    assert.equal(plateReopened.parts.find((p) => p.name === 'plate')?.badges.includes('Stale'), false);
    assert.equal(plateReopened.parts.find((p) => p.name === 'plate')?.badges.includes('Missing'), false);

    await selectPartInSidebar('boss');
    const bossReopened = await readInspector();
    assert.deepEqual(bossReopened.position, [4, 7, -6]);
    assert.deepEqual(bossReopened.rotation, [0, 0, 0]);
    assert.deepEqual(bossReopened.scale, [2, 1, 1.5]);
    approx(bossReopened.metrics.Width, 12, 'relocated boss width');
    approx(bossReopened.metrics.Height, 8, 'relocated boss height');
    approx(bossReopened.metrics.Depth, 9, 'relocated boss depth');
    assert.ok(bossReopened.bodyText.includes(bossBPath), 'boss source path resolved to relocated folder');
    assert.equal(bossReopened.parts.find((p) => p.name === 'boss')?.badges.includes('Stale'), false);
    assert.equal(bossReopened.parts.find((p) => p.name === 'boss')?.badges.includes('Missing'), false);
    checks.push('Reopened .forge3d from a relocated folder with both parts Current and exact transforms preserved');

    // ── Gate 6 (#17): Stale detection, manual vs auto-rebuild, lock guard, failure/last-good, Locate… ──
    await setAutoRebuild(false);
    await togglePartLock('boss');
    await waitFor(
      `Array.from(document.querySelectorAll('button')).some((b) => b.title === 'Unlock part')`,
      'boss locked',
    );

    // Edit BOTH sources on disk in the relocated folder:
    // 1) plate's transitive include lib/dims.scad (base_w: 20 -> 30)
    // 2) boss.stl (6x6x8 -> 10x6x8)
    await fs.writeFile(dimsBPath, 'base_w = 30;\n');
    await fs.writeFile(bossBPath, buildBoxStlZUp(10, 6, 8));

    // Wait for live Electron watcher to flag BOTH parts as Stale while Auto-rebuild is OFF.
    await waitFor(`(() => {
      const text = document.body.innerText;
      return text.includes('Rebuild Stale (1)') && text.includes('STALE') || (
        Array.from(document.querySelectorAll('span')).filter((s) => s.textContent.trim().toUpperCase() === 'STALE').length >= 2
      );
    })()`, 'both plate and boss marked Stale by live file watcher');

    // Confirm locked boss cannot be rebuilt (Rebuild Part button disabled).
    await selectPartInSidebar('boss');
    const lockedBossState = await readInspector();
    assert.equal(lockedBossState.parts.find((p) => p.name === 'boss')?.locked, true);
    assert.equal(lockedBossState.rebuildButton?.disabled, true, 'locked part Rebuild button must be disabled');

    // Test failed build preserves last-good geometry & placement on plate.
    await selectPartInSidebar('plate');
    await fs.writeFile(plateBPath, 'cube(broken syntax;\n');
    await pause(250);
    await clickButton({ exact: 'Rebuild Part' });
    await waitFor(
      `Array.from(document.querySelectorAll('span')).some((s) => s.textContent.trim().toUpperCase() === 'FAILED')`,
      'plate marked Failed on syntax error',
    );
    const failedPlateState = await readInspector();
    assert.deepEqual(failedPlateState.position, [10, 5, -4], 'failed rebuild preserves position');
    assert.deepEqual(failedPlateState.rotation, [0, 90, 0], 'failed rebuild preserves rotation');
    assert.deepEqual(failedPlateState.scale, [1, 2, 1], 'failed rebuild preserves scale');
    approx(failedPlateState.metrics.Depth, 20, 'failed rebuild keeps last-good cached geometry');

    // Restore valid plate.scad and manually rebuild plate.
    await fs.writeFile(plateBPath, originalPlate);
    await pause(250);
    await clickButton({ exact: 'Rebuild Part' });
    await waitFor(
      `!Array.from(document.querySelectorAll('span')).some((s) => ['FAILED', 'BUILDING…'].includes(s.textContent.trim().toUpperCase())) && document.body.innerText.includes('30 mm')`,
      'plate rebuilt to 30 mm depth',
    );
    const rebuiltPlateState = await readInspector();
    assert.deepEqual(rebuiltPlateState.position, [10, 5, -4], 'manual rebuild preserves position');
    assert.deepEqual(rebuiltPlateState.rotation, [0, 90, 0], 'manual rebuild preserves rotation');
    assert.deepEqual(rebuiltPlateState.scale, [1, 2, 1], 'manual rebuild preserves scale');
    approx(rebuiltPlateState.metrics.Width, 12, 'rebuilt plate width');
    approx(rebuiltPlateState.metrics.Height, 8, 'rebuilt plate height');
    approx(rebuiltPlateState.metrics.Depth, 30, 'rebuilt plate depth after dims.scad edit');
    assert.equal(rebuiltPlateState.bodyText.includes('1 error'), false, 'successful rebuild clears prior part error from Problems');

    // Re-enable Auto-rebuild and unlock boss -> unlocks and auto-rebuilds boss.stl!
    await setAutoRebuild(true);
    await selectPartInSidebar('boss');
    await togglePartLock('boss');
    await waitFor(`(() => {
      const divs = Array.from(document.querySelectorAll('div'));
      const widthRow = divs.find((d) => d.children.length === 2 && d.children[0].textContent.trim() === 'Width');
      return widthRow && Math.abs(Number.parseFloat(widthRow.children[1].textContent) - 20) < 0.1;
    })()`, 'unlocked stale boss auto-rebuilt to Width=20 mm');
    const rebuiltBossState = await readInspector();
    assert.deepEqual(rebuiltBossState.position, [4, 7, -6], 'boss rebuild preserves position');
    assert.deepEqual(rebuiltBossState.rotation, [0, 0, 0], 'boss rebuild preserves rotation');
    assert.deepEqual(rebuiltBossState.scale, [2, 1, 1.5], 'boss rebuild preserves scale');
    approx(rebuiltBossState.metrics.Width, 20, 'rebuilt boss width');
    approx(rebuiltBossState.metrics.Height, 8, 'rebuilt boss height');
    approx(rebuiltBossState.metrics.Depth, 9, 'rebuilt boss depth');

    // Test Missing state + Locate… relink preserving placement.
    const bossMovedPath = path.join(projectB, 'parts', 'boss-moved.stl');
    await fs.rename(bossBPath, bossMovedPath);
    await waitFor(
      `Array.from(document.querySelectorAll('span')).some((s) => s.textContent.trim().toUpperCase() === 'MISSING')`,
      'boss marked Missing when source renamed',
    );
    queueOpen(bossMovedPath);
    await clickButton({ exact: 'Locate…' });
    await waitFor(
      `!Array.from(document.querySelectorAll('span')).some((s) => s.textContent.trim().toUpperCase() === 'MISSING') && document.body.innerText.includes('boss-moved.stl')`,
      'boss relinked via Locate… and rebuilt to Current',
    );
    const relinkedBossState = await readInspector();
    assert.deepEqual(relinkedBossState.position, [4, 7, -6], 'Locate preserves position');
    assert.deepEqual(relinkedBossState.rotation, [0, 0, 0], 'Locate preserves rotation');
    assert.deepEqual(relinkedBossState.scale, [2, 1, 1.5], 'Locate preserves scale');

    // Test live Auto-rebuild on disk edit without clicking any button (dims.scad: 30 -> 26).
    await selectPartInSidebar('plate');
    await fs.writeFile(dimsBPath, 'base_w = 26;\n');
    await waitFor(`(() => {
      const divs = Array.from(document.querySelectorAll('div'));
      const depthRow = divs.find((d) => d.children.length === 2 && d.children[0].textContent.trim() === 'Depth');
      const stalePills = Array.from(document.querySelectorAll('span')).filter((s) => ['STALE', 'BUILDING…', 'BUILDING'].includes(s.textContent.trim().toUpperCase()));
      return depthRow && Math.abs(Number.parseFloat(depthRow.children[1].textContent) - 26) < 0.1 && stalePills.length === 0;
    })()`, 'plate live auto-rebuilt on dims.scad edit to Depth=26 mm');
    const liveRebuiltPlate = await readInspector();
    assert.deepEqual(liveRebuiltPlate.position, [10, 5, -4], 'live auto-rebuild preserves position');
    assert.deepEqual(liveRebuiltPlate.rotation, [0, 90, 0], 'live auto-rebuild preserves rotation');
    assert.deepEqual(liveRebuiltPlate.scale, [1, 2, 1], 'live auto-rebuild preserves scale');
    approx(liveRebuiltPlate.metrics.Width, 12, 'live rebuilt plate width');
    approx(liveRebuiltPlate.metrics.Height, 8, 'live rebuilt plate height');
    approx(liveRebuiltPlate.metrics.Depth, 26, 'live rebuilt plate depth');
    await captureScreenshot('02-refreshed-assembly.png');
    checks.push('Verified live watcher stale detection, lock guard, failed-build last-good preservation, Locate relink, manual rebuild, and live auto-rebuild preserving all transforms');

    // ── Gate 6b (#81): Export selected part STL only (excluding other visible parts) ──
    await selectPartInSidebar('plate');
    const selectedExportPath = path.join(projectB, 'selected-plate.stl');
    queueSave(selectedExportPath);
    await clickButton({ exact: 'Export' });
    await waitFor(`Boolean(document.querySelector('button[data-export-choice="selected-stl"]'))`, 'Export dialog shows Selected part STL');
    await captureScreenshot('04-export-selected-dialog.png');
    await clickButton({ selector: 'button[data-export-choice="selected-stl"]' });
    const selectedExportDeadline = Date.now() + 20_000;
    while (Date.now() < selectedExportDeadline) {
      const size = await fs.stat(selectedExportPath).then((s) => s.size, () => 0);
      if (size > 100) break;
      await pause(100);
    }
    const selectedParsed = parseSTL(new Uint8Array(await fs.readFile(selectedExportPath)));
    assert.equal(selectedParsed.triangleCount, 12, 'Selected part STL must contain only plate (12 triangles), not boss');
    const selMin = [Infinity, Infinity, Infinity];
    const selMax = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < selectedParsed.vertices.length; i += 1) {
      const axis = i % 3;
      selMin[axis] = Math.min(selMin[axis], selectedParsed.vertices[i]);
      selMax[axis] = Math.max(selMax[axis], selectedParsed.vertices[i]);
    }
    // plate only (Z-up): X:[-2, 10], Y:[4, 30], Z:[5, 13]
    approx(selMin[0], -2, 'selected STL min X');
    approx(selMax[0], 10, 'selected STL max X (boss excluded)');
    approx(selMin[1], 4, 'selected STL min Y');
    approx(selMax[1], 30, 'selected STL max Y');
    approx(selMin[2], 5, 'selected STL min Z');
    approx(selMax[2], 13, 'selected STL max Z');
    checks.push('Exported Selected part STL via GUI Export dialog with exact Z-up bounds and other visible parts excluded (#81)');

    // ── Gate 6c (#82): Logged measurements mark Stale when referenced part moves while untouched part stays clean ──
    await clickButton({ prefix: 'Save Scene' });
    await waitFor(`!Array.from(document.querySelectorAll('button')).some((b) => b.textContent.trim() === 'Save Scene *')`, 'saved rig.forge3d before measurement test');
    const docForMeasure = JSON.parse(await fs.readFile(projectBPath, 'utf8'));
    const platePartId = docForMeasure.parts.find((p) => p.name === 'plate').id;
    const bossPartId = docForMeasure.parts.find((p) => p.name === 'boss').id;
    docForMeasure.measurements = [
      {
        id: 'm-plate',
        label: 'plate',
        distance: 12,
        createdAt: 1700000000001,
        points: [
          { position: [-2, 4, 5], partId: platePartId },
          { position: [10, 4, 5], partId: platePartId },
        ],
      },
      {
        id: 'm-boss',
        label: 'boss',
        distance: 20,
        createdAt: 1700000000002,
        points: [
          { position: [4, 6, 7], partId: bossPartId },
          { position: [24, 6, 7], partId: bossPartId },
        ],
      },
    ];
    await fs.writeFile(projectBPath, `${JSON.stringify(docForMeasure, null, 2)}\n`);
    await waitFor(`document.body.innerText.includes('12.00 mm') && document.body.innerText.includes('20.00 mm')`, 'live-reloaded measurements in Session Log');
    assert.equal(await evalJS(`document.querySelectorAll('[data-measurement-stale="true"]').length`), 0, 'measurements start current before move');

    await selectPartInSidebar('plate');
    await setInspectorNumber('X', 15);
    await waitFor(`document.querySelectorAll('[data-measurement-stale="true"]').length === 1`, 'moving plate marks only plate measurement Stale');
    // Scroll Session Log into view so screenshot clearly shows the Stale badge and untouched measurement.
    await evalJS(`document.querySelector('[data-measurement-stale="true"]')?.scrollIntoView({ block: 'center' })`);
    await captureScreenshot('05-stale-measurement.png');
    await setInspectorNumber('X', 10);
    await waitFor(`document.querySelectorAll('[data-measurement-stale="true"]').length === 0`, 'restoring plate X=10 clears Stale badge');
    checks.push('Verified logged measurement Stale badge when referenced part moves while untouched part measurement stays current (#82)');

    // ── Gate 6d (#83): Failed boolean exposes Copy Error & dev Open Boolean Wrapper, preserves inputs ──
    await selectPartInSidebar('boss');
    await setInspectorNumber('X', 120);
    await waitFor(`(() => {
      const l = Array.from(document.querySelectorAll('label')).find((x) => x.querySelector('span')?.textContent.trim() === 'X');
      return Number(l?.querySelector('input')?.value) === 120;
    })()`, 'moved boss to non-overlapping X=120');
    await selectPartInSidebar('plate');
    await clickButton({ exact: 'Intersect' });
    await waitFor(
      `Array.from(document.querySelectorAll('button')).some((b) => b.textContent.trim() === 'Copy Error') && Array.from(document.querySelectorAll('button')).some((b) => b.textContent.trim() === 'Open Boolean Wrapper')`,
      'failed Intersect shows Copy Error and Open Boolean Wrapper actions in Problems',
    );
    const failedBoolState = await readInspector();
    assert.equal(failedBoolState.parts.find((p) => p.name === 'plate')?.hidden, false, 'failed boolean keeps plate visible');
    assert.equal(failedBoolState.parts.find((p) => p.name === 'boss')?.hidden, false, 'failed boolean keeps boss visible');

    await clickButton({ exact: 'Copy Error' });
    await waitFor(`window.forgeAPI.readClipboardText().then((t) => String(t).includes('Operation: intersect'))`, 'clipboard updated with boolean diagnostic report');
    const copiedReport = await evalJS(`window.forgeAPI.readClipboardText()`);
    assert.match(copiedReport, /Operation: intersect/);
    assert.match(copiedReport, /Operands: plate, boss/);
    assert.match(copiedReport, /Make sure the selected parts overlap/);
    assert.match(copiedReport, /Boolean wrapper: .*boolean\.scad/);

    const wrapperPath = await evalJS(`Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Open Boolean Wrapper')?.title || ''`);
    assert.ok(wrapperPath.endsWith('boolean.scad'), `Expected preserved wrapper path, got "${wrapperPath}"`);
    const wrapperContent = await fs.readFile(wrapperPath, 'utf8');
    assert.match(wrapperContent, /intersection\(\) \{/);
    await clickButton({ exact: 'Open Boolean Wrapper' });
    await captureScreenshot('06-boolean-failure-recovery.png');
    await fs.rm(path.dirname(wrapperPath), { recursive: true, force: true }).catch(() => {});

    // Move boss back to X=4 so it overlaps plate cleanly for Gate 7 Union.
    await selectPartInSidebar('boss');
    await setInspectorNumber('X', 4);
    await waitFor(`(() => {
      const l = Array.from(document.querySelectorAll('label')).find((x) => x.querySelector('span')?.textContent.trim() === 'X');
      return Number(l?.querySelector('input')?.value) === 4;
    })()`, 'restored boss to X=4');
    checks.push('Verified failed boolean Copy Error clipboard report and dev Open Boolean Wrapper retention while keeping source parts visible (#83)');

    // ── Gate 7 (#6 & #11): Run native OpenSCAD boolean (Union) in live Electron ──
    await selectPartInSidebar('plate');
    await clickButton({ exact: 'Union' });
    await waitFor(
      `Array.from(document.querySelectorAll('div')).some((d) => d.style.fontSize === '18px' && d.textContent.trim() === 'plate union boss')`,
      'native OpenSCAD union created derived part',
    );
    const unionState = await readInspector();
    approx(unionState.metrics.Width, 26, 'union width (X: -2..24)');
    approx(unionState.metrics.Height, 10, 'union height (Y: 5..15)');
    approx(unionState.metrics.Depth, 26, 'union depth (Z: -30..-4)');
    approx(unionState.metrics['Floor Distance'], 5, 'union floor distance');
    assert.equal(unionState.parts.find((p) => p.name === 'plate')?.hidden, true, 'plate hidden after union');
    assert.equal(unionState.parts.find((p) => p.name === 'boss')?.hidden, true, 'boss hidden after union');

    // Save updated project (overwriting relocated projectBPath directly) and reopen to prove derived round-trip.
    await clickButton({ prefix: 'Save Scene' });
    await waitFor(`!Array.from(document.querySelectorAll('button')).some((b) => b.textContent.trim() === 'Save Scene *')`, 'saved rig.forge3d with derived union');
    const savedWithUnion = JSON.parse(await fs.readFile(projectBPath, 'utf8'));
    const derivedDiskPart = savedWithUnion.parts.find((p) => p.name === 'plate union boss');
    assert.ok(derivedDiskPart, 'derived union part written to .forge3d');
    assert.equal(derivedDiskPart.source.kind, 'derived');
    assert.equal(derivedDiskPart.source.operation, 'union');
    assert.equal(derivedDiskPart.source.operands.length, 2);

    // Select a different part before reopening so we prove reopening selects the visible derived result cleanly.
    await selectPartInSidebar('plate');
    queueOpen(projectBPath);
    await clickButton({ exact: 'Open Scene' });
    await waitFor(
      `Array.from(document.querySelectorAll('div')).some((d) => d.style.fontSize === '18px' && d.textContent.trim() === 'plate union boss')`,
      'reopened project automatically selected visible derived union',
    );
    await captureScreenshot('03-boolean-assembly.png');
    checks.push('Executed native OpenSCAD union in Electron, verified combined bounds, and round-tripped derived part through .forge3d');

    // ── Gate 8 (#6 & #16): Export combined Z-up STL and verify bounds/geometry ──
    const exportPath = path.join(projectB, 'combined-export.stl');
    queueSave(exportPath);
    await clickButton({ exact: 'Export' });
    await waitFor(`Boolean(document.querySelector('button[data-export-choice="stl"]'))`, 'Export dialog opened');
    await clickButton({ selector: 'button[data-export-choice="stl"]' });
    const exportDeadline = Date.now() + 20_000;
    while (Date.now() < exportDeadline) {
      const size = await fs.stat(exportPath).then((s) => s.size, () => 0);
      if (size > 100) break;
      await pause(100);
    }

    const stlBytes = await fs.readFile(exportPath);
    const parsed = parseSTL(new Uint8Array(stlBytes));
    assert.ok(parsed.triangleCount >= 12, `Expected >= 12 triangles, got ${parsed.triangleCount}`);
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < parsed.vertices.length; i += 1) {
      const axis = i % 3;
      min[axis] = Math.min(min[axis], parsed.vertices[i]);
      max[axis] = Math.max(max[axis], parsed.vertices[i]);
    }
    // Expected Z-up bounds for plate ([-2,10] x [4,30] x [5,13]) U boss ([4,24] x [6,15] x [7,15]):
    // X: [-2, 24] (26), Y: [4, 30] (26), Z: [5, 15] (10)
    approx(min[0], -2, 'STL min X');
    approx(max[0], 24, 'STL max X');
    approx(min[1], 4, 'STL min Y (Z-up)');
    approx(max[1], 30, 'STL max Y (Z-up)');
    approx(min[2], 5, 'STL min Z (Z-up elevation)');
    approx(max[2], 15, 'STL max Z (Z-up top)');
    checks.push(`Exported combined Z-up STL (${parsed.triangleCount} triangles, bounds X:[${min[0].toFixed(2)},${max[0].toFixed(2)}] Y:[${min[1].toFixed(2)},${max[1].toFixed(2)}] Z:[${min[2].toFixed(2)},${max[2].toFixed(2)}])`);

    assert.equal(dialogQueues.open.length, 0, 'All queued open dialogs consumed');
    assert.equal(dialogQueues.save.length, 0, 'All queued save dialogs consumed');

    console.log(`FORGE3D_ASSEMBLY_V1_PROOF ${JSON.stringify({
      ok: true,
      checks,
      screenshots,
      stl: {
        filePath: exportPath,
        bytes: stlBytes.length,
        triangles: parsed.triangleCount,
        bounds: { min, max },
      },
      consoleErrors,
    })}`);

    win.close();
    app.exit(0);
  } catch (error) {
    console.error(`FORGE3D_ASSEMBLY_V1_PROOF ${JSON.stringify({
      ok: false,
      checks,
      screenshots,
      error: error.stack || String(error),
    })}`);
    win?.close();
    app.exit(1);
  }
}

app.whenReady().then(() => {
  setTimeout(() => { runProof(); }, 200);
});
