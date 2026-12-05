import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { nameStdinSource, createScadSourceRenderer, formatScadFailure } from '../electron/scad-source.mjs'

async function fixture(t, renderInput) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forge3d-source-test-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const inputPath = path.join(dir, 'buffer.scad')
  const outputPath = path.join(dir, 'output.stl')
  return {
    dir, inputPath, outputPath,
    render: createScadSourceRenderer({ renderInput, createPaths: () => ({ inputPath, outputPath }) }),
  }
}

test('SCAD file import supplies an output path and preserves native bytes, diagnostics and source', async (t) => {
  const stlBuffer = Buffer.from('solid fixture\nendsolid fixture')
  const f = await fixture(t, async (input, output, options) => {
    assert.equal(input, sourcePath)
    assert.equal(typeof output, 'string')
    assert.equal(options.cwd, path.dirname(sourcePath))
    assert.equal(options.removeInput, false)
    assert.equal(await fs.readFile(path.join(options.cwd, 'size.scad'), 'utf8'), 'size=10;')
    await fs.writeFile(output, stlBuffer)
    return { stlBuffer, stdout: 'echo', stderr: 'warning', command: 'openscad fixture' }
  })
  const sourcePath = path.join(f.dir, 'source.scad')
  await fs.writeFile(sourcePath, 'include <size.scad>; cube(size);')
  await fs.writeFile(path.join(f.dir, 'size.scad'), 'size=10;')
  const result = await f.render({ sourcePath, sourceName: 'source.scad' })
  assert.deepEqual(result.stlBuffer, stlBuffer)
  assert.equal(result.stderr, 'warning')
  assert.equal(result.stdout, 'echo')
  assert.deepEqual(result.source, { kind: 'scad-file', filePath: sourcePath })
  assert.match(await fs.readFile(sourcePath, 'utf8'), /include/)
  await assert.rejects(fs.access(f.outputPath), { code: 'ENOENT' })
})

test('Design buffers use the same result contract and remove only successful scratch files', async (t) => {
  const f = await fixture(t, async (input, output, options) => {
    assert.equal(await fs.readFile(input, 'utf8'), 'cube(2);')
    assert.deepEqual(options.defineOverrides, ['$fn=16'])
    assert.equal(options.requestId, 'design-1')
    await fs.writeFile(output, 'mesh')
    return { stlBuffer: Buffer.from('mesh'), stdout: '', stderr: '' }
  })
  const sourcePath = path.join(f.dir, 'saved.scad')
  await fs.writeFile(sourcePath, 'cube(1);')
  const result = await f.render({ code: 'cube(2);', sourcePath, requestId: 'design-1', defineOverrides: ['$fn=16'] })
  assert.deepEqual(result.source, { kind: 'active-render', filePath: sourcePath })
  assert.equal(await fs.readFile(sourcePath, 'utf8'), 'cube(1);')
  await assert.rejects(fs.access(f.inputPath), { code: 'ENOENT' })
  await assert.rejects(fs.access(f.outputPath), { code: 'ENOENT' })
})

test('failed renders preserve source/debug input, clean partial output and retain diagnostics', async (t) => {
  const f = await fixture(t, async (input, output) => {
    await fs.writeFile(output, 'partial')
    throw Object.assign(new Error('render failed'), { stderr: `ERROR in ${input}`, code: 1 })
  })
  await assert.rejects(f.render({ code: 'invalid', sourceName: 'Broken.scad' }), (error) => {
    assert.equal(error.code, 1)
    assert.match(error.forgeMessage, /ERROR in Broken.scad/)
    assert.equal(error.debugSourcePath, f.inputPath)
    return true
  })
  assert.equal(await fs.readFile(f.inputPath, 'utf8'), 'invalid')
  await assert.rejects(fs.access(f.outputPath), { code: 'ENOENT' })
  const sourcePath = path.join(f.dir, 'import.scad')
  await fs.writeFile(sourcePath, 'bad import')
  await assert.rejects(f.render({ sourcePath }))
  assert.equal(await fs.readFile(sourcePath, 'utf8'), 'bad import')
})

test('empty native results fail explicitly instead of creating empty Assembly parts', async (t) => {
  const f = await fixture(t, async () => ({ stlBuffer: Buffer.alloc(0) }))
  await assert.rejects(f.render({ code: 'cube(1);' }), /no STL geometry/)
  assert.equal(formatScadFailure(new Error('missing source')), 'missing source')
})

test('a saved document buffer is piped through stdin from its folder; unsaved buffers are not', async (t) => {
  const seen = []
  const f = await fixture(t, async (input, output, options) => {
    seen.push(options)
    await fs.writeFile(output, 'mesh')
    return { stlBuffer: Buffer.from('mesh'), stdout: '', stderr: 'WARNING: x in file <stdin>, line 2' }
  })
  const sourcePath = path.join(f.dir, 'saved.scad')
  await fs.writeFile(sourcePath, 'cube(1);')
  const saved = await f.render({ code: 'import("part.stl");', sourcePath, sourceName: 'saved.scad' })
  assert.equal(seen[0].stdinCode, 'import("part.stl");')
  assert.equal(seen[0].cwd, path.dirname(sourcePath))
  assert.equal(saved.stderr, 'WARNING: x in file saved.scad, line 2')

  await f.render({ code: 'cube(2);' })
  assert.equal('stdinCode' in seen[1], false, 'an unsaved buffer has no folder to resolve against')
})

test('stdin and scratch input names are replaced with the document name', () => {
  assert.equal(nameStdinSource('ERROR: syntax error in file <stdin>, line 1', null, 'bracket.scad'),
    'ERROR: syntax error in file bracket.scad, line 1')
  assert.equal(nameStdinSource('in file /tmp/.forge3d-preview-1.scad', '/tmp/.forge3d-preview-1.scad', 'b.scad'), 'in file b.scad')
  assert.equal(nameStdinSource(undefined, null, 'b.scad'), '')
})

test('an unsaved buffer resolves relative paths from baseDir; a saved file ignores it', async (t) => {
  const seen = []
  const f = await fixture(t, async (input, output, options) => {
    seen.push(options)
    await fs.writeFile(output, 'mesh')
    return { stlBuffer: Buffer.from('mesh'), stdout: '', stderr: '' }
  })
  const baseDir = path.join(f.dir, 'workspace')
  await f.render({ code: 'import("peg.stl");', baseDir })
  assert.equal(seen[0].cwd, baseDir)
  assert.equal(seen[0].stdinCode, 'import("peg.stl");')
  assert.equal('baseDir' in seen[0], false, 'baseDir is not forwarded to the native renderer')

  const sourcePath = path.join(f.dir, 'saved.scad')
  await fs.writeFile(sourcePath, 'cube(1);')
  await f.render({ code: 'cube(2);', sourcePath, baseDir })
  assert.equal(seen[1].cwd, path.dirname(sourcePath))
})
