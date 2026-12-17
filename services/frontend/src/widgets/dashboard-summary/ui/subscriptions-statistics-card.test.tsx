import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createInstance } from 'i18next'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import type { SystemSubscriptionsStats } from '@/shared/api/generated'
import SubscriptionStatisticsCard from './subscriptions-statistics-card'

const i18n = createInstance()
await i18n.init({ lng: 'en', resources: { en: { translation: {} } }, react: { useSuspense: false } })

const emptyStats: SystemSubscriptionsStats = {
  total_subscriptions: 0,
  active_subscriptions: 0,
  online_subscriptions: 0,
  expired_subscriptions: 0,
  limited_subscriptions: 0,
  on_hold_subscriptions: 0,
  disabled_subscriptions: 0,
  incoming_bandwidth: 0,
  outgoing_bandwidth: 0,
}

function render(data?: SystemSubscriptionsStats) {
  return renderToStaticMarkup(<I18nextProvider i18n={i18n}><SubscriptionStatisticsCard data={data} /></I18nextProvider>)
}

function statisticsText(html: string) {
  return Array.from(html.matchAll(/>(statistics\.[a-zA-Z]+|[0-9]+%?)</g), match => match[1])
}

test('dashboard rows retain order and use active subscribers only as the online denominator', () => {
  const html = render({
    ...emptyStats,
    total_subscriptions: 80,
    active_subscriptions: 40,
    online_subscriptions: 10,
    expired_subscriptions: 8,
    limited_subscriptions: 4,
    on_hold_subscriptions: 2,
    disabled_subscriptions: 5,
  })
  assert.deepEqual(statisticsText(html), [
    'statistics.subscriptions',
    'statistics.subscriptions', '80',
    'statistics.activeSubscriptions', '50%', '40',
    'statistics.onlineSubscriptions', '25%', '10',
    'statistics.expiredSubscriptions', '10%', '8',
    'statistics.limitedSubscriptions', '5%', '4',
    'statistics.onHoldSubscriptions', '3%', '2',
    'statistics.disabledSubscriptions', '6%', '5',
  ])
})

test('missing totals show zeros and never produce invalid percentages', () => {
  const missing = render()
  assert.equal(missing, render(emptyStats))
  assert.equal(statisticsText(missing).filter(value => value === '0').length, 7)
  const noDenominator = render({ ...emptyStats, online_subscriptions: 4, expired_subscriptions: 2 })
  assert.equal(statisticsText(noDenominator).some(value => value.endsWith('%')), false)
  assert.doesNotMatch(noDenominator, /(?:NaN|Infinity)%/)
})
