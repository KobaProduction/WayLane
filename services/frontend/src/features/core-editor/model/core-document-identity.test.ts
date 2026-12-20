import { describe, expect, test } from 'bun:test'
import { resolveCoreDocumentIdentity as resolve, requestedCoreEngine, shouldBlockCoreEditorTransition as blocked } from './core-document-identity'

const id = '73213a45-2195-457c-adea-deead27c02b4'
const editor = (id: string, search = '', base = '/core-configurations') => ({ pathname: base + '/' + id, search })
const dirty = { navigationDirty: true, saving: false, blockInDocumentNavigation: false }

describe('canonical Core document identity', () => {
  test('saved UUID and numeric IDs select their own API independently of a stale hint', () => {
    expect(resolve(id, null)).toEqual({ documentId: id, engine: 'blazecore', key: 'blazecore:' + id })
    expect(resolve(id.toUpperCase(), 'xray')).toEqual(resolve(id, 'blazecore'))
    expect(resolve('17', 'blazecore')).toEqual({ documentId: '17', engine: 'xray', key: 'numeric:17' })
    expect(resolve('17', 'wg')).toBeNull()
    expect(resolve('0017', null)).toEqual(resolve('17', 'xray'))
    expect(resolve('not-a-document', 'blazecore')).toBeNull()
    expect(resolve('17', 'unknown')).toBeNull()
  })

  test('defaults new docs to the shared JSON editor and supports legacy kind links without creating standalone WG', () => {
    expect(resolve('new', null)?.engine).toBe('blazecore')
    expect(resolve('new', requestedCoreEngine(new URLSearchParams('kind=blazecore')))?.engine).toBe('blazecore')
    expect(resolve('new', requestedCoreEngine(new URLSearchParams('kind=blazecore&engine=xray')))?.engine).toBe('xray')
    expect(resolve('new', 'wg')).toBeNull()
  })

  test('same draft can change tabs; real engine/ID changes guard every dirty route alias', () => {
    expect(blocked(editor(id, '?engine=xray'), editor(id, '?engine=blazecore&tab=routing'), dirty)).toBe(false)
    expect(blocked(editor('new', '?kind=blazecore'), editor('new', '?kind=xray'), dirty)).toBe(true)
    expect(blocked(editor('new', '?kind=xray'), editor('new', '?engine=xray&tab=dns'), dirty)).toBe(false)
    expect(blocked(editor('17'), editor('18'), dirty)).toBe(true)
    const presets = { pathname: '/nodes/presets', search: '' }
    expect(blocked(editor('17'), presets, dirty)).toBe(true)
    expect(blocked(editor('17'), presets, { navigationDirty: false, saving: false })).toBe(false)
    expect(blocked(editor('17'), editor('17'), dirty)).toBe(false)
    expect(blocked(editor('17'), editor('18'), { navigationDirty: false, saving: true })).toBe(true)
    expect(blocked(editor(id, '?engine=blazecore'), editor(id, '?engine=blazecore&tab=routing', '/nodes/cores'), dirty)).toBe(false)
    expect(blocked(editor(id), editor('17', '?engine=wg', '/nodes/cores'), dirty)).toBe(true)
    expect(blocked(editor(id), editor(id, '?tab=routing'), { ...dirty, saving: true })).toBe(true)
    expect(blocked(editor(id), editor(id, '?tab=routing'), { ...dirty, blockInDocumentNavigation: true })).toBe(true)
    expect(blocked(editor(id), { pathname: '/nodes', search: '' }, { navigationDirty: false, saving: false })).toBe(false)
  })
})
