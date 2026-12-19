import { expect, test } from 'bun:test'
import { coreConfigurationDocumentUrl, coreConfigurationListUrl } from '@/entities/core-config'
import { activeCatalogEngines, catalogEngine } from './catalog-engines'

test('only Xray/BlazeCore are active while historic URL hints stay metadata-only', () => {
  expect(activeCatalogEngines).toEqual(['xray', 'blazecore'])
  expect(catalogEngine('blazecore')).toBe('blazecore')
  for (const hint of ['wg', 'legacy', 'singbox', 'mtproto']) expect(catalogEngine(hint)).toBe('legacy')
  expect(coreConfigurationListUrl('legacy')).toBe('/core-configurations?engine=legacy')
  expect(coreConfigurationDocumentUrl(21, 'xray', 'assignments')).toBe('/core-configurations/21?engine=xray&tab=assignments')
})
