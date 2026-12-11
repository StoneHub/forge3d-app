import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { getThemeColors } from '../src/forge3d/theme.js'

const tokensCss = fs.readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8')

test('Forge Carbon + Ember dark and light theme tokens match CSS variables', () => {
  const dark = getThemeColors('dark')
  const light = getThemeColors('light')

  assert.equal(dark.bg, '#101215')
  assert.equal(dark.bgPanel, '#181b21')
  assert.equal(dark.accent, '#f07a45')
  assert.equal(dark.statusBg, '#13151a')

  assert.equal(light.bg, '#efede8')
  assert.equal(light.bgPanel, '#ffffff')
  assert.equal(light.accent, '#d2551f')

  for (const token of ['--f-bg:', '--f-panel:', '--f-accent:', '--f-toolbar:', '--f-hud-bg:']) {
    assert.ok(tokensCss.includes(token), `tokens.css missing ${token}`)
  }
  assert.ok(tokensCss.includes('#f07a45'), 'dark Forge Ember accent present in tokens.css')
  assert.ok(tokensCss.includes('#d2551f'), 'light Forge Ember accent present in tokens.css')
})
