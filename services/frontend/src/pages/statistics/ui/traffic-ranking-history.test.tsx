import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { createInstance } from 'i18next'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import type { TrafficRanking } from '@/entities/usage-analytics'
import { dailyChange } from '../model/traffic-plot'
import { RankingHistory } from './traffic-ranking-history'

const local = (day: number, hour = 0) => new Date(2026, 0, day, hour).toISOString()
const partial: TrafficRanking = {
  group_by: 'subscription', direction_available: true, source: 'node_agent_xray_usage_hours',
  granularity: 'observation_utc_hour', billing_authoritative: false, period: 'day',
  start: local(1, 20), end: local(2),
  coverage_start: local(1, 20), coverage_end: local(1, 22),
  limit: 25, offset: 0, has_more: false, total_groups: 3, total_upload: '19', total_download: '11',
  total_bytes: '30', sample_count: 4, rows: [],
  buckets: [{ period_start: local(1), incomplete: true,
    upload: '19', download: '11', total_bytes: '30', sample_count: 4 }],
}

test('trend compares adjacent complete local days only, ignoring today and missing samples', () => {
  const now = Date.parse(local(3, 8))
  const buckets = [1, 2, 3].map(day => ({ ...partial.buckets[0], total_bytes: String(100 * day),
    period_start: local(day), incomplete: day === 3 }))
  const data = { ...partial, buckets, end: local(3, 9) }
  expect(dailyChange(data, 'total_bytes', now)).toBe(1)
  expect(dailyChange({ ...data, buckets: buckets.slice(1) }, 'total_bytes', now)).toBeNull()
  expect(dailyChange({ ...data, end: null }, 'total_bytes', now + 86400000)).toBeNull()
})

for (const lng of ['ru', 'en', 'fa', 'zh']) {
  test(`one partial observation draws a graph; no observations do not, in ${lng}`, async () => {
    const translation = JSON.parse(readFileSync(`public/statics/locales/${lng}.json`, 'utf8'))
    const i18n = createInstance()
    await i18n.init({ lng, resources: { [lng]: { translation } } })
    const history = (data: TrafficRanking) => renderToStaticMarkup(<I18nextProvider i18n={i18n}>
      <RankingHistory data={data} metric="total_bytes" now={Date.parse('2026-01-04T00:00:00Z')} compare={[]} select={() => {}} lines={false} setLines={() => {}} onDay={() => {}} />
    </I18nextProvider>)
    const chart = history(partial)
    expect(chart).toContain(translation.trafficHistory.chartLabel)
    expect(chart).toContain('data-incomplete="true"')
    expect(chart).toContain('30 B')
    const empty = history({ ...partial, buckets: [], sample_count: 0, coverage_start: null, coverage_end: null })
    expect(empty).toContain(translation.trafficHistory.empty)
    expect(empty).not.toContain('role="slider"')
  })
}
