import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const languages = ['ru', 'en', 'fa', 'zh'] as const
const load = (code: string) => JSON.parse(readFileSync(`public/statics/locales/${code}.json`, 'utf8'))

function leaves(tree: unknown, path = ''): string[] {
  if (typeof tree === 'string') return [path]
  if (!tree || typeof tree !== 'object' || Array.isArray(tree)) return []
  return Object.entries(tree).flatMap(([key, value]) => leaves(value, path ? `${path}.${key}` : key))
}

test('device admission and event UI have complete nonblank translations', () => {
  const keys = leaves(load('en').subscriptionDeviceEvents.ui).sort()
  for (const language of languages) {
    const ui = load(language).subscriptionDeviceEvents.ui
    assert.deepEqual(leaves(ui).sort(), keys, `missing keys in ${language}`)
    for (const key of keys) {
      const value = key.split('.').reduce<unknown>((result, part) => (result as Record<string, unknown>)[part], ui)
      assert.equal(typeof value, 'string', `${language}:${key}`)
      assert.ok((value as string).trim(), `${language}:${key} empty`)
    }
    for (const state of ['pending', 'sending', 'failed', 'delivered', 'exhausted', 'cancelled']) {
      assert.equal(typeof ui.eventState[state], 'string')
      assert.equal(typeof ui.delivery[state], 'string')
    }
  }
})

test('visible device event labels resolve through the translation catalog', () => {
  const source = [
    'src/features/admins/model/subscription-integrations.ts',
    'src/features/subscriptions/model/use-device-events-journal.ts',
    'src/pages/settings-webhook/ui/webhook-settings-page.tsx',
    'src/features/subscriptions/ui/subscription-device-events.tsx',
  ].map(path => readFileSync(path, 'utf8')).join('\n')
  for (const match of source.matchAll(/subscriptionDeviceEvents\.ui\.([A-Za-z0-9_.]+)/g)) {
    const key = match[1]
    if (key.endsWith('.')) continue
    const text = key.split('.').reduce<unknown>((value, part) => (value as Record<string, unknown> | undefined)?.[part], load('en').subscriptionDeviceEvents.ui)
    assert.equal(typeof text, 'string', `missing: ${key}`)
  }
})
