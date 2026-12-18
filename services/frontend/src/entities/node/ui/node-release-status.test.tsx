import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createInstance } from 'i18next'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { NodeReleaseStatus } from './node-release-status'
import type { NodeReleaseOperation } from '../model/node-lifecycle-operation'

const operation: NodeReleaseOperation = {
  node_uuid: 'fixture-node', updated_at: null, operation_id: 'synthetic', generation: 1, action: 'update', image: null, previous_image: null,
  status: 'idle', phase: 'idle', progress: 0, error_code: null,
}

async function releaseStatusView(lng: 'en' | 'ru' | 'fa' | 'zh') {
  const i18n = createInstance()
  const resource = new URL('../../../../public/statics/locales/' + lng + '.json', import.meta.url)
  const translation = JSON.parse(readFileSync(resource, 'utf8'))
  await i18n.init({ lng, fallbackLng: false, resources: { [lng]: { translation } }, interpolation: { escapeValue: false } })
  return (value?: NodeReleaseOperation) => renderToStaticMarkup(
    createElement(I18nextProvider, { i18n }, createElement(NodeReleaseStatus, { operation: value })),
  )
}

test('initial node operation has no invented progress or success', async () => {
  const view = await releaseStatusView('ru')
  const notFetched = view()
  assert.match(notFetched, /не загружено/)
  assert.doesNotMatch(notFetched, /Операции пока не выполнялись/)
  const idle = view(operation)
  assert.match(idle, /Операции пока не выполнялись/)
  assert.doesNotMatch(idle, /0%|<progress|Agent сообщил об успехе/)
})

test('queued update is not success and rollback is distinct from failure', async () => {
  const view = await releaseStatusView('ru')
  const queued = view({ ...operation, status: 'queued', phase: 'download', progress: 10 })
  assert.match(queued, /В очереди/)
  assert.match(queued, /Этап: download/)
  assert.doesNotMatch(queued, /об успехе/)
  const rolledBack = view({ ...operation, status: 'rolled_back', phase: 'rollback', progress: 100 })
  assert.match(rolledBack, /Выполнен откат по отчёту/)
  assert.doesNotMatch(rolledBack, /<progress/)
})

test('an active operation renders reported zero but never invents missing progress', async () => {
  const view = await releaseStatusView('en')
  const active = { ...operation, status: 'running', phase: null } as const
  assert.match(view({ ...active, progress: null }), /Stage: —/)
  assert.doesNotMatch(view({ ...active, progress: null }), /<progress|0%/)
  const reportedZero = view({ ...active, progress: 0 })
  assert.match(reportedZero, /aria-label="Node operation stage progress"/)
  assert.match(reportedZero, /value="0"/)
  assert.match(reportedZero, /0% of stages completed/)
})

test('node release view uses each shipped locale without changing raw report identifiers', async () => {
  const updated_at = '2026-11-17T10:00:00Z'
  const report: NodeReleaseOperation = { ...operation, status: 'failed', phase: 'download', error_code: 'E_FIXTURE', updated_at, generation: 1234 }
  const captions = {
    en: ['Operation failed', 'Stage: download', 'Error code: E_FIXTURE'],
    ru: ['Операция завершилась с ошибкой', 'Этап: download', 'Код ошибки: E_FIXTURE'],
    fa: ['عملیات با خطا پایان یافت', 'مرحله: download', 'کد خطا: E_FIXTURE'],
    zh: ['操作失败', '阶段：download', '错误代码：E_FIXTURE'],
  } as const
  for (const [lng, labels] of Object.entries(captions) as [keyof typeof captions, readonly string[]][]) {
    const html = (await releaseStatusView(lng))(report)
    for (const label of labels) assert.ok(html.includes(label), lng + ': ' + label)
    assert.ok(html.includes(report.generation.toLocaleString(lng)))
    assert.ok(html.includes(new Date(updated_at).toLocaleString(lng)))
    assert.doesNotMatch(html, /nodeReleaseOperation\.|<progress/)
  }
})
