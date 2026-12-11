import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

// Run the production loadFileSnapshot callback with chosen editor state, so the
// "Disk changed" decision is tested as shipped rather than as a copy.
const source = readFileSync(new URL('../src/Forge3D.jsx', import.meta.url), 'utf8');
const start = source.indexOf('  const loadFileSnapshot = useCallback');
const end = source.indexOf('  const loadFileSnapshotRef = useRef', start);
assert.ok(start >= 0 && end > start, 'loadFileSnapshot callback not found');
const callbackSource = source.slice(start, end);

function flow({ code, savedCode, diskContent }) {
  const calls = { pending: [], replaced: [], status: [], diff: [] };
  const env = {
    useCallback: (fn) => fn,
    forgeAPI: {
      readFileSnapshot: async (filePath) => ({ exists: true, filePath, name: 'part.scad', content: diskContent }),
    },
    code,
    savedCode,
    currentFileName: 'part.scad',
    queueAutoFitView() {},
    replaceCodeWithoutHistory: (next) => calls.replaced.push(next),
    setPendingExternalSnapshot: (value) => calls.pending.push(value),
    setComparisonCode() {},
    setShowDiffEditor: (value) => calls.diff.push(value),
    setSavedCode() {},
    setCurrentFileName() {},
    setCurrentFilePath() {},
    setStatusMessage: (message) => calls.status.push(message),
  };
  vm.runInNewContext(`${callbackSource};globalThis.load = loadFileSnapshot;`, env);
  return { load: env.load, calls };
}

test('an unsaved edit to an opened file is not reported as a disk change', async () => {
  const { load, calls } = flow({ code: 'cube(11);', savedCode: 'cube(10);', diskContent: 'cube(10);' });
  const result = await load('/models/part.scad', { quiet: true, reason: 'restore' });
  assert.equal(result.reused, true);
  assert.equal(result.reason, 'disk-unchanged');
  assert.deepEqual(calls.pending, [null], 'no conflict banner, and any stale one is cleared');
  assert.deepEqual(calls.replaced, [], 'the unsaved edit is kept');
});

test('a real disk change under unsaved edits still asks the user to choose', async () => {
  const { load, calls } = flow({ code: 'cube(11);', savedCode: 'cube(10);', diskContent: 'cube(20);' });
  const result = await load('/models/part.scad');
  assert.equal(result.skipped, true);
  assert.equal(result.reason, 'dirty');
  assert.equal(calls.pending.length, 1);
  assert.equal(calls.pending[0].content, 'cube(20);');
  assert.deepEqual(calls.replaced, [], 'the unsaved edit is kept until the user chooses');
});

test('a disk change with no unsaved edits reloads the file without trapping in diff view', async () => {
  const { load, calls } = flow({ code: 'cube(10);', savedCode: 'cube(10);', diskContent: 'cube(20);' });
  const result = await load('/models/part.scad');
  assert.equal(result.applied, true);
  assert.deepEqual(calls.replaced, ['cube(20);']);
  assert.deepEqual(calls.diff, [false], 'clean reload should keep the normal editor visible');
});

test('the watch effects do not re-run on every edit', () => {
  const effects = source.slice(source.indexOf('forgeAPI.watchFile?.(currentFilePath)'), source.indexOf('// Watch every file the last render'));
  assert.ok(effects.includes('loadFileSnapshotRef.current(currentFilePath'));
  assert.ok(!/\}, \[[^\]]*loadFileSnapshot[^\]]*\]\);/.test(effects), 'loadFileSnapshot must not be an effect dependency');
});
