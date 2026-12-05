import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTerminalSnapshotStore, toSnapshotFileName } from '../electron/terminal-snapshot.mjs';

function tempBase(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge3d-snapshot-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('snapshot file names are single safe .scad names on every platform', () => {
  assert.equal(toSnapshotFileName('bracket.scad'), 'bracket.scad');
  assert.equal(toSnapshotFileName('Bracket'), 'Bracket.scad');
  assert.equal(toSnapshotFileName('../../etc/passwd'), 'passwd.scad');
  assert.equal(toSnapshotFileName('C:\\Users\\me\\part.SCAD'), 'part.scad');
  assert.equal(toSnapshotFileName('a:b*c?.scad'), 'a_b_c_.scad');
  assert.equal(toSnapshotFileName('CON'), '_CON.scad');
  assert.equal(toSnapshotFileName('con.backup.scad'), '_con.backup.scad');
  assert.equal(toSnapshotFileName('console.scad'), 'console.scad');
  assert.equal(toSnapshotFileName('trailing. '), 'trailing.scad');
  assert.equal(toSnapshotFileName(''), 'untitled.scad');
  assert.equal(toSnapshotFileName(null), 'untitled.scad');
  assert.equal(toSnapshotFileName('..'), 'untitled.scad');
});

test('write creates a session folder holding exactly the current model', (t) => {
  const base = tempBase(t);
  const store = createTerminalSnapshotStore({ baseDir: base });
  assert.equal(store.dir, null);

  const first = store.write({ name: 'bracket.scad', code: 'cube(10);' });
  assert.equal(path.dirname(first.dir), base);
  assert.match(path.basename(first.dir), /^forge3d-terminal-/);
  assert.equal(fs.readFileSync(first.filePath, 'utf8'), 'cube(10);');

  const second = store.write({ name: 'vessel.scad', code: 'sphere(4);' });
  assert.equal(second.dir, first.dir, 'one folder per session');
  assert.deepEqual(fs.readdirSync(second.dir), ['vessel.scad'], 'the previous document is removed');
  assert.equal(fs.readFileSync(second.filePath, 'utf8'), 'sphere(4);');
});

test('sync updates an existing folder but never creates one', (t) => {
  const store = createTerminalSnapshotStore({ baseDir: tempBase(t) });
  assert.equal(store.sync({ name: 'a.scad', code: 'cube(1);' }), null);
  assert.equal(store.dir, null);

  store.write({ name: 'a.scad', code: 'cube(1);' });
  const updated = store.sync({ name: 'a.scad', code: 'cube(2);' });
  assert.equal(fs.readFileSync(updated.filePath, 'utf8'), 'cube(2);');
});

test('dispose removes only the session folder', (t) => {
  const base = tempBase(t);
  fs.writeFileSync(path.join(base, 'keep.scad'), 'cube(1);');
  const store = createTerminalSnapshotStore({ baseDir: base });
  const { dir } = store.write({ name: 'a.scad', code: 'cube(1);' });
  store.dispose();
  assert.equal(fs.existsSync(dir), false);
  assert.equal(store.dir, null);
  assert.ok(fs.existsSync(path.join(base, 'keep.scad')));
});
