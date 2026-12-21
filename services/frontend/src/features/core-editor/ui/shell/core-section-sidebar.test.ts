import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { guardSectionNavigation, type EditorNavigation } from '../../model/editor-commands'
import { CORE_EDITOR_ADAPTERS } from '../../lib/core-editor-adapters'
import { CoreSectionTabs, nextEnabledTabIndex } from './core-section-sidebar'

test('keyboard traversal wraps in each direction and Home and End select the enabled boundaries', () => {
  for (const rtl of [false, true]) {
    assert.equal(nextEnabledTabIndex('Home', 2, 4, rtl), 0)
    assert.equal(nextEnabledTabIndex('End', 1, 4, rtl), 3)
    assert.equal(nextEnabledTabIndex('ArrowLeft', 0, 4, rtl), rtl ? 1 : 3)
    assert.equal(nextEnabledTabIndex('ArrowRight', 3, 4, rtl), rtl ? 2 : 0)
  }
})

test('dirty JSON, pending loads and read locks block both tabs and programmatic section changes', () => {
  const calls: string[] = []
  const navigation: EditorNavigation = { active: 'inbounds', blocked: false, select: id => calls.push(id) }
  const clean = { dirty: false, busy: false }
  for (const [blocked, mode] of [[true, clean], [false, { ...clean, dirty: true }], [false, { ...clean, busy: true }]] as const) {
    const guarded = guardSectionNavigation({ ...navigation, blocked }, mode)
    guarded.select('outbounds')
    const html = renderToStaticMarkup(createElement(CoreSectionTabs, { ...guarded, sections: CORE_EDITOR_ADAPTERS.xray.sections }))
    const tabs = html.match(/<button[^>]*role="tab"[^>]*>/g) ?? []
    assert.ok(tabs.length > 1)
    assert.equal(tabs.filter(tab => !tab.includes('disabled=""')).length, 1)
    assert.equal(tabs.filter(tab => tab.includes('tabindex="0"') || tab.includes('tabIndex="0"')).length, 1)
  }
  assert.deepEqual(calls, [])
  guardSectionNavigation(navigation, clean).select('outbounds')
  assert.deepEqual(calls, ['outbounds'])
})
