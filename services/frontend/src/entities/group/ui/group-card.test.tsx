import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createInstance } from 'i18next'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { GroupCard } from './group-card'

test('group cards name subscriptions, expose state beyond color, and give the edit target a button', async () => {
  const translation = JSON.parse(readFileSync('public/statics/locales/ru.json', 'utf8'))
  const i18n = createInstance()
  await i18n.init({ lng: 'ru', resources: { ru: { translation } } })
  const group = { id: 1, name: 'Тестовая группа', total_users: 21, inbound_tags: [] }
  const view = (is_disabled: boolean) => renderToStaticMarkup(
    <I18nextProvider i18n={i18n}><GroupCard group={{ ...group, is_disabled }} onEdit={() => {}} /></I18nextProvider>,
  )
  const active = view(false)
  const disabled = view(true)
  assert.match(active, /Подписок: 21/)
  assert.match(active, /lucide-circle-check/)
  assert.match(disabled, /lucide-circle-minus/)
  assert.match(disabled, /Отключена/)
  assert.match(active, /<button[^>]*>Тестовая группа<\/button>/)
  assert.doesNotMatch(active, /пользовател/i)
})
