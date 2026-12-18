import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { createInstance } from 'i18next'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import type { TrafficRanking } from '@/entities/usage-analytics'
import { RankingCoverage, RankingHistory } from './traffic-ranking-history'

// Mirrors the synthetic owner API fixture in test_traffic_ranking.py: 30 bytes measured
// within a single daily bucket cut at 20:00 UTC by the date filter.
const partial: TrafficRanking = {
  group_by: 'subscription', direction_available: true, source: 'node_agent_xray_usage_hours',
  granularity: 'observation_utc_hour', billing_authoritative: false, period: 'day',
  start: '2026-01-01T20:00:00Z', end: '2026-01-02T00:00:00Z',
  coverage_start: '2026-01-01T20:00:00Z', coverage_end: '2026-01-01T22:00:00Z',
  limit: 25, offset: 0, has_more: false, total_groups: 3, total_upload: '19', total_download: '11',
  total_bytes: '30', sample_count: 4, rows: [],
  buckets: [{ period_start: '2026-01-01T00:00:00Z', incomplete: true,
    upload: '19', download: '11', total_bytes: '30', sample_count: 4 }],
}

for (const lng of ['ru', 'en', 'fa', 'zh']) {
  test(`one partial observation draws a graph; no observations do not, in ${lng}`, async () => {
    const translation = JSON.parse(readFileSync(`public/statics/locales/${lng}.json`, 'utf8'))
    const i18n = createInstance()
    await i18n.init({ lng, resources: { [lng]: { translation } } })
    const history = (data: TrafficRanking) => renderToStaticMarkup(<I18nextProvider i18n={i18n}>
      <RankingCoverage data={data} />
      {data.sample_count > 0 && <RankingHistory data={data} metric="total_bytes" now={Date.parse('2026-01-04T00:00:00Z')} onHourly={() => {}} />}
    </I18nextProvider>)
    const chart = history(partial)
    expect(chart).toContain(translation.trafficHistory.chartLabel)
    expect(chart).toContain(translation.trafficHistory.partialExplanation)
    expect(chart).toContain('data-incomplete="true"')
    expect(chart).toContain('30 Б')
    expect(chart).not.toContain('data-measured-zero')
    const empty = history({ ...partial, buckets: [], sample_count: 0, coverage_start: null, coverage_end: null })
    expect(empty).toContain(translation.trafficHistory.empty)
    expect(empty).not.toContain('<svg')
  })
}
