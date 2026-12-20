import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'bun:test'

const sections = {
  session: ['rawObjectRequired', 'revisionUnavailable', 'historyUnavailable'],
  xrayFile: ['importDraft', 'importHint', 'checking', 'rejected'],
  xrayAssignments: ['description', 'deploy', 'confirmTitle', 'confirmDescription', 'confirm', 'queued', 'verifying',
    'applied', 'superseded', 'rejected', 'failed', 'checkStatus', 'checking', 'blocked', 'missingTarget'],
  blaze: ['checkNodeCompatibility', 'nodeCompatibilityHint', 'savedCatalogUnavailable', 'savedCatalogPermission',
    'noSavedConfigurations', 'legacySavedDocument', 'policyReferenceMoveUp', 'policyReferenceMoveDown',
    'policyReferenceMoved', 'policyReferenceRemove'],
} as const

describe('Universal Editor new controls are translated', () => {
  for (const locale of ['en', 'ru', 'fa', 'zh']) {
    test(locale, () => {
      const file = 'public/statics/locales/' + locale + '.json'
      const dict = JSON.parse(readFileSync(file, 'utf8'))
      for (const [section, keys] of Object.entries(sections)) {
        for (const key of keys) expect(typeof dict.coreEditor[section][key]).toBe('string')
      }
      for (const key of ['revision', 'node', 'generation']) {
        expect(dict.coreEditor.xrayAssignments.confirmDescription).toContain('{{' + key + '}}')
      }
      for (const key of ['name', 'position', 'total']) {
        expect(dict.coreEditor.blaze.policyReferenceMoved).toContain('{{' + key + '}}')
      }
      for (const key of ['partial', 'unavailable']) {
        expect(typeof dict.vpnLibrary[key]).toBe('string')
      }
      for (const code of ['inbound', 'outbound', 'amnezia', 'settings', 'routing', 'document']) {
        expect(typeof dict.vpnLibrary.warnings[code]).toBe('string')
      }
      expect(typeof dict.nodes.blazecore.operationUnknown).toBe('string')
    })
  }
})
