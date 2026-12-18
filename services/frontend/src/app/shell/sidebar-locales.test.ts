import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('TLS navigation item is localized for all supported admin languages', () => {
  const source = readFileSync('src/app/shell/sidebar-navigation.ts', 'utf8')
  assert.match(source, /title: 'nodes\.tlsNav'/)
  assert.doesNotMatch(source, /title: 'TLS-сертификаты'/)
  for (const locale of ['ru', 'en', 'fa', 'zh']) {
    const copy = JSON.parse(readFileSync(`public/statics/locales/${locale}.json`, 'utf8'))
    assert.ok(copy.nodes.tlsNav.trim(), `${locale}: missing TLS label`)
  }
})

test('Russian and English labels distinguish operator status, subscription counts and navigation', () => {
  for (const locale of ['ru', 'en']) {
    const copy = JSON.parse(readFileSync(`public/statics/locales/${locale}.json`, 'utf8'))
    const text = copy.subscriptionOperator
    for (const state of ['active', 'disabled', 'on_hold', 'limited', 'expired', 'unknown']) {
      assert.ok(text.technicalStates[state].trim())
      assert.notEqual(text.technicalStates[state], state)
    }
    for (const amount of [0, 1, 2, 5, 11, 21, 22]) {
      const plural = new Intl.PluralRules(locale).select(amount)
      assert.ok(text['selected_' + plural].includes('{{count}}'))
    }
    assert.notEqual(copy.navigationUX.autonomousNodes, copy.navigationUX.telemetry)
    assert.ok(copy.groupCatalog.subscriptionCount.trim())
  }
})
