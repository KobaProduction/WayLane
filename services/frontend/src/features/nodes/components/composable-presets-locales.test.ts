import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const languages = ['ru', 'en', 'fa', 'zh']
const labels = (locale: string): Record<string, string> => JSON.parse(readFileSync(`public/statics/locales/${locale}.json`, 'utf8')).nodes.presets.blocks

test('composable block catalog has complete translated UI including secret warnings', () => {
  const expected = Object.keys(labels('en')).sort()
  assert.ok(expected.length >= 40)
  for (const locale of languages) {
    const translations = labels(locale)
    assert.deepEqual(Object.keys(translations).sort(), expected, locale)
    for (const [key, value] of Object.entries(translations)) assert.ok(value.trim(), `${locale}:${key}`)
    const common = JSON.parse(readFileSync(`public/statics/locales/${locale}.json`, 'utf8')).nodes.presets
    assert.equal(typeof common.title, 'string')
    assert.ok(common.title && !common.title.startsWith('Xray'))
    assert.ok(translations.syntaxHelp.includes('%preset:block:UUID%'))
    assert.ok(translations.syntaxHelp.includes('%preset:tls:UUID%'))
  }
})
