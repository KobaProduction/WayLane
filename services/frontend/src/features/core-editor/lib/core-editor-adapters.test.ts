import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { CORE_EDITOR_ADAPTERS, getCoreEditorAdapter, resolveCoreEditorEngine } from './core-editor-adapters'
import { coreConfigurationDocumentUrl } from '@/entities/core-config'

const source = (path: string) => readFileSync(`src/features/core-editor/${path}`, 'utf8')

test('Unified editor keeps JSON forms for Xray and BlazeCore without conflating native formats', () => {
  assert.deepEqual(Object.keys(CORE_EDITOR_ADAPTERS), ['xray', 'blazecore'])
  for (const engine of Object.keys(CORE_EDITOR_ADAPTERS) as Array<keyof typeof CORE_EDITOR_ADAPTERS>) {
    assert.equal(getCoreEditorAdapter(engine).userDocumentFormat, 'json')
    assert.ok(getCoreEditorAdapter(engine).sections.some(section => section.id === 'advanced'))
    assert.ok(getCoreEditorAdapter(engine).sections.some(section => section.id === 'inbounds'))
    assert.equal(typeof getCoreEditorAdapter(engine).createEmpty, 'function')
    assert.equal(typeof getCoreEditorAdapter(engine).parseDocument, 'function')
    assert.equal(typeof getCoreEditorAdapter(engine).serializeDocument, 'function')
    assert.equal(typeof getCoreEditorAdapter(engine).validateDocument, 'function')
  }
  assert.equal(getCoreEditorAdapter('blazecore').nativeConfigFormat, 'json')
})

test('saved document identity wins over a stale engine query', () => {
  const uuid = '73213a45-2195-457c-adea-deead27c02b4'
  assert.equal(resolveCoreEditorEngine('17', 'xray'), 'xray')
  assert.equal(resolveCoreEditorEngine('17', 'wg'), null)
  assert.equal(resolveCoreEditorEngine('17', 'blazecore'), 'xray')
  assert.equal(resolveCoreEditorEngine(uuid, 'xray'), 'blazecore')
  assert.equal(resolveCoreEditorEngine(uuid, null), 'blazecore')
  assert.equal(resolveCoreEditorEngine('new', 'wg'), null)
  assert.equal(resolveCoreEditorEngine('17', 'unknown'), null)
})

test('Xray and BlazeCore enter one route and share one editor workspace', () => {
  const route = source('ui/core-editor-page.tsx')
  const pasarguard = source('ui/xray/xray-editor-adapter.tsx')
  const blaze = source('ui/blaze/blazecore-editor-adapter.tsx')
  const pageRoute = readFileSync('src/pages/core-editor/ui/core-editor-route.tsx', 'utf8')

  assert.ok(pageRoute.includes("@/features/core-editor"))
  assert.ok(pageRoute.includes('resolveCoreDocumentIdentity'))
  assert.equal(route.match(/<CoreEditorWorkspace\b/g)?.length, 1)
  for (const binding of [pasarguard, blaze]) {
    assert.doesNotMatch(binding, /<(CoreEditorWorkspace|CoreDocumentHeader|CoreSectionTabs|PageHeader)\b/)
  }
})

test('The preset link opens the saved configuration on its presets tab', () => {
  const documentId = '73213a45-2195-457c-adea-deead27c02b4'
  assert.equal(coreConfigurationDocumentUrl(documentId, 'blazecore', 'presets'),
    '/core-configurations/' + documentId + '?engine=blazecore&tab=presets')
})

test('The editor mode selector and preview are localized', () => {
  for (const language of ['en', 'ru', 'fa', 'zh']) {
    const labels = JSON.parse(readFileSync(`public/statics/locales/${language}.json`, 'utf8')).coreEditor.presentation
    for (const key of ['json', 'source', 'preview', 'previewHint', 'previewError']) assert.ok(labels[key])
  }
})
