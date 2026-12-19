import assert from 'node:assert/strict'
import { test } from 'node:test'
import { templateNavigation } from './template-navigation'

test('a client-template reader sees the same title and links before and after route loading', () => {
  const clientOnly = templateNavigation('/templates', false, true)
  assert.deepEqual(clientOnly.tabs.map(tab => tab.url), ['/templates/client'])
  assert.equal(clientOnly.activeId, 'client')
  assert.equal(clientOnly.title, 'templates.clientTemplates')
  assert.deepEqual(templateNavigation('/templates/client/', false, true), clientOnly)
})

test('subscription template pages are labeled distinctly; unprivileged tabs stay absent', () => {
  const subscriptions = templateNavigation('/templates/subscriptions', true, false)
  assert.equal(subscriptions.title, 'templates.subscriptionTemplates')
  assert.deepEqual(subscriptions.tabs.map(tab => tab.url), ['/templates/subscriptions'])
  assert.deepEqual(templateNavigation('/templates', false, false).tabs, [])
})
