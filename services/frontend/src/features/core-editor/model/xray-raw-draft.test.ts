import { describe, expect, test } from 'bun:test'
import { mergeXrayRawSection, readXrayRawTab } from './xray-raw-draft'

describe('raw Core draft JSON shape', () => {
  test('valid JSON is not enough: full document must be an object', () => {
    for (const text of ['[]', 'null', '17', '"inbounds"']) {
      expect(readXrayRawTab(text, 'all')).toEqual({ ok: false, reason: 'object' })
    }
    const original = { inbounds: [], extension: { setting: 17 } }
    expect(readXrayRawTab(JSON.stringify(original), 'all')).toEqual({ ok: true, parsed: original })
    expect(readXrayRawTab('{', 'all')).toMatchObject({ ok: false, reason: 'syntax' })
  })

  test('every filtered section independently requires an array', () => {
    for (const tab of ['inbounds', 'outbounds', 'routing'] as const) {
      expect(readXrayRawTab('{}', tab)).toEqual({ ok: false, reason: 'array' })
      expect(readXrayRawTab('[]', tab)).toEqual({ ok: true, parsed: [] })
      expect(readXrayRawTab('[', tab)).toMatchObject({ ok: false, reason: 'syntax' })
    }
  })

  test('correcting one filtered section preserves unrelated and unknown fields', () => {
    const full = {
      inbounds: [{ tag: 'entry' }], outbounds: [{ tag: 'default' }],
      routing: { domainStrategy: 'AsIs', rules: [], extension: { setting: 1 } }, appExtension: { count: 7 },
    }
    const rules = [{ outboundTag: 'default', ip: ['127.0.0.1'] }]
    const merged = mergeXrayRawSection(full, 'routing', rules)
    expect(merged).toEqual({ ...full, routing: { ...full.routing, rules } })
    expect(full.routing.rules).toEqual([])
    expect(mergeXrayRawSection(full, 'outbounds', [])).toEqual({ ...full, outbounds: [] })
  })
})
