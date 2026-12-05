import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDependencyWatcher, parseDependencyFile, selectWatchableDependencies } from '../electron/openscad-deps.mjs';

function tempDir(t) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'forge3d-deps-test-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// macOS FSEvents can miss a write made in the same instant a watch starts; in
// the app, edits always arrive well after the render that set the watch.
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

const waitFor = async (predicate, timeoutMs = 3000) => {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for watcher');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

test('parses the Makefile-style file OpenSCAD writes with -d, including escaped spaces', () => {
  // Shape captured from OpenSCAD 2026.10 on macOS: include, use and import()
  // targets, then the input file itself.
  const text = '/tmp/out.stl: \\\n\t/proj\\ dir/lib/inc.scad \\\n\t/proj\\ dir/lib/bolt\\ lib.scad \\\n\t/proj/m.stl \\\n\t/tmp/.preview.scad\n';
  assert.deepEqual(parseDependencyFile(text), [
    '/proj dir/lib/inc.scad',
    '/proj dir/lib/bolt lib.scad',
    '/proj/m.stl',
    '/tmp/.preview.scad',
  ]);
});

test('parses OpenSCAD 2021.01 output captured on Windows 11', () => {
  // Backslash target with an unescaped space, forward-slash dependencies, CRLF.
  const text = 'E:\\Forge3D\\depstest\\proj dir\\out.stl: \\\r\n\tE:/Forge3D/depstest/proj\\ dir/lib/bolt\\ lib.scad \\\r\n\tE:/Forge3D/depstest/proj\\ dir/main.scad\r\n\r\n';
  assert.deepEqual(parseDependencyFile(text), [
    'E:/Forge3D/depstest/proj dir/lib/bolt lib.scad',
    'E:/Forge3D/depstest/proj dir/main.scad',
  ]);
});

test('a Windows drive colon is not mistaken for the target separator', () => {
  const text = 'C:/Users/me/AppData/Local/Temp/out.stl: \\\r\n\tC:/models/lib/bolts.scad \\\r\n\tE:/shared/plate.stl\r\n';
  assert.deepEqual(parseDependencyFile(text), ['C:/models/lib/bolts.scad', 'E:/shared/plate.stl']);
});

test('empty, missing or targetless files yield no dependencies; $$ and duplicates are handled', () => {
  assert.deepEqual(parseDependencyFile(''), []);
  assert.deepEqual(parseDependencyFile(null), []);
  assert.deepEqual(parseDependencyFile('no separator here'), []);
  assert.deepEqual(parseDependencyFile('out.stl: /a/$$x.scad /a/$$x.scad'), ['/a/$x.scad']);
});

test('watchable dependencies exclude the open document and missing files', (t) => {
  const dir = tempDir(t);
  const open = path.join(dir, 'main.scad');
  const lib = path.join(dir, 'lib.scad');
  fs.writeFileSync(open, 'include <lib.scad>');
  fs.writeFileSync(lib, 'x = 1;');
  assert.deepEqual(
    selectWatchableDependencies([open, lib, lib, path.join(dir, 'gone.stl')], { exclude: [open] }),
    [lib],
  );
});

test('the watcher reports a change, survives atomic replacement, and stops after set([])', async (t) => {
  const dir = tempDir(t);
  const lib = path.join(dir, 'lib.scad');
  fs.writeFileSync(lib, 'x = 1;');
  const events = [];
  const watcher = createDependencyWatcher({ debounceMs: 30, onChange: (event) => events.push(event) });
  t.after(() => watcher.close());

  assert.deepEqual(watcher.set([lib]), [lib]);
  await settle();
  fs.writeFileSync(lib, 'x = 2;');
  await waitFor(() => events.length >= 1);
  assert.deepEqual(events[0], { filePath: lib, exists: true });

  // Agents and editors often write a temp file and rename it over the original.
  await settle();
  const temp = path.join(dir, 'lib.scad.tmp');
  fs.writeFileSync(temp, 'x = 3;');
  fs.renameSync(temp, lib);
  await waitFor(() => events.length >= 2);
  assert.equal(events.at(-1).filePath, lib);

  const count = events.length;
  watcher.set([]);
  fs.writeFileSync(lib, 'x = 4;');
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(events.length, count, 'no events after the path is unwatched');
});

test('a deleted dependency is watched through its folder and reported when it returns', async (t) => {
  const dir = tempDir(t);
  const lib = path.join(dir, 'lib.scad');
  fs.writeFileSync(lib, 'x = 1;');
  const events = [];
  const watcher = createDependencyWatcher({ debounceMs: 30, onChange: (event) => events.push(event) });
  t.after(() => watcher.close());
  watcher.set([lib]);
  await settle();

  fs.rmSync(lib);
  await waitFor(() => events.some((event) => event.exists === false));
  await settle();

  fs.writeFileSync(lib, 'x = 2;');
  await waitFor(() => events.at(-1).exists === true);
  assert.equal(events.at(-1).filePath, lib);
});
