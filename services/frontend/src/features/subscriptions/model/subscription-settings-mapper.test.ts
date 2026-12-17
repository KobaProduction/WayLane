import { describe, expect, it } from 'bun:test'
import { subscriptionFormValues, subscriptionSettingsPayload } from './subscription-settings-mapper'

describe('subscription settings form and payload', () => {
  it('uses shared defaults without overwriting explicit format and browser restrictions', () => {
    const defaults = subscriptionFormValues()
    expect(defaults.update_interval).toBe(24)
    expect(defaults.manual_sub_request.wireguard).toBe(true)
    const form = subscriptionFormValues({
      rules: [{ pattern: '.*', target: 'links', response_headers: { 'X-Retry': 15 } }],
      response_headers: { 'X-Flag': false, 'X-Name': 'raw' },
      allow_browser_config: false,
      manual_sub_request: { wireguard: false },
    })
    expect(form.allow_browser_config).toBe(false)
    expect(form.manual_sub_request.wireguard).toBe(false)
    expect(form.manual_sub_request.links).toBe(true)
    expect(form.response_headers).toEqual({ 'X-Flag': 'false', 'X-Name': 'raw' })
    expect(form.rules[0].response_headers).toEqual({ 'X-Retry': '15' })
  })

  it('trims and drops blank values for both general and per-rule headers', () => {
    const { subscription } = subscriptionSettingsPayload({
      custom_variables: [{ key: ' TAG ', value: ' blue ' }, { key: ' ', value: 'ignored' }],
      rules: [{ pattern: '  .*  ', target: 'links', response_headers: { ' Rule ': ' v ', ' ': 'unused' } }],
      response_headers: { ' General ': ' value ', Empty: ' ' },
    })
    expect(subscription.custom_variables).toEqual([{ key: 'TAG', value: 'blue' }])
    expect(subscription.rules).toEqual([{ pattern: '.*', target: 'links', response_headers: { Rule: 'v' } }])
    expect(subscription.response_headers).toEqual({ General: 'value' })
  })

  it('keeps the first recommendation per platform and HWID audience, skipping unnamed apps', () => {
    const app = { platform: 'android' as const, recommended: true, download_links: [] }
    const { subscription } = subscriptionSettingsPayload({
      custom_variables: [], rules: [],
      applications: [
        { ...app, name: '  ' }, { ...app, name: ' One ' }, { ...app, name: 'Two' },
        { ...app, name: 'HWID', show_when_hwid_enabled: true },
        { ...app, name: 'Other', platform: 'ios' },
      ],
    })
    expect(subscription.applications.map(({ name, recommended }) => [name, recommended])).toEqual([
      ['One', true], ['Two', false], ['HWID', true], ['Other', true],
    ])
  })
})
