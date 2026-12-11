import assert from 'node:assert/strict'
import test from 'node:test'
import { buildLspCandidates, resolveLspBin } from '../electron/lsp-bin.mjs'

test('FORGE3D_LSP_BIN takes priority over default install paths and PATH', () => {
  const customPath = '/custom/bin/openscad-language-server'
  const result = resolveLspBin({
    platform: 'darwin',
    env: { FORGE3D_LSP_BIN: customPath, PATH: '/usr/bin:/opt/homebrew/bin' },
    existsSync: (candidate) => candidate === customPath || candidate === '/opt/homebrew/bin/openscad-language-server',
  })
  assert.equal(result.path, customPath)
  assert.equal(result.source, 'FORGE3D_LSP_BIN')
  assert.equal(result.error, null)
})

test('resolves openscad-language-server from PATH on macOS, Linux, and Windows', () => {
  const mac = resolveLspBin({
    platform: 'darwin',
    env: { PATH: '/tmp/tools:/usr/bin' },
    existsSync: (candidate) => candidate === '/tmp/tools/openscad-language-server',
  })
  assert.equal(mac.path, '/tmp/tools/openscad-language-server')
  assert.equal(mac.source, 'PATH')

  const win = resolveLspBin({
    platform: 'win32',
    env: { PATH: 'C:\\Tools;C:\\Windows\\System32' },
    existsSync: (candidate) => candidate === 'C:\\Tools\\openscad-language-server.exe',
  })
  assert.equal(win.path, 'C:\\Tools\\openscad-language-server.exe')
  assert.equal(win.source, 'PATH')
})

test('reports missing external LSP cleanly with actionable guidance', () => {
  const candidates = buildLspCandidates({ platform: 'linux', env: { PATH: '/usr/local/bin' } })
  assert.ok(candidates.length > 0)
  const result = resolveLspBin({
    platform: 'linux',
    env: { PATH: '/usr/local/bin' },
    existsSync: () => false,
  })
  assert.equal(result.path, null)
  assert.equal(result.source, null)
  assert.match(result.error, /not found/i)
  assert.match(result.message, /FORGE3D_LSP_BIN/)
})
