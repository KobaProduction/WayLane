import { describe, expect, it } from 'bun:test'
import { POLICY_REASONS, type ResponsePolicy, type ResponseRule } from './response-policy-contract'
import { activePolicyReason, moveResponseRule, withoutTranslation } from './response-policy-draft'

describe('response policy draft', () => {
  it('resolves a removed external reason to the visible fallback', () => {
    expect(activePolicyReason([...POLICY_REASONS, 'external:TEST'], 'external:TEST')).toBe('external:TEST')
    expect(activePolicyReason(POLICY_REASONS, 'external:TEST')).toBe('device_limit')
    expect(activePolicyReason(POLICY_REASONS, 'client_blocked')).toBe('client_blocked')
  })

  it('reorders only adjacent valid positions without changing the saved list', () => {
    const first: ResponseRule = { id: '1', name: 'one', ua_match: 'exact', ua_value: '', mode: 'http_error', reason: 'device_limit' }
    const second = { ...first, id: '2' }
    const rules = [first, second]
    expect(moveResponseRule(rules, 0, 1)).toEqual([second, first])
    expect(moveResponseRule(rules, 1, -1)).toEqual([second, first])
    expect(moveResponseRule(rules, 0, -1)).toBe(rules)
    expect(moveResponseRule(rules, 1, 1)).toBe(rules)
    expect(rules).toEqual([first, second])
  })

  it('removes just one translation and only drops its reason after the last locale', () => {
    const en = { title: 'English', lines: ['one'] }
    const ru = { title: 'Русский', lines: ['один'] }
    const saved: ResponsePolicy = {
      enabled: false, rules: [], external_denial_codes: [],
      notices: { device_limit: { ru, en }, client_blocked: { en } },
    }
    const next = withoutTranslation(saved, 'device_limit', 'ru')
    expect(next.notices.device_limit).toEqual({ en })
    expect(withoutTranslation(next, 'device_limit', 'en').notices).toEqual({ client_blocked: { en } })
    expect(saved.notices.device_limit).toEqual({ ru, en })
  })
})
