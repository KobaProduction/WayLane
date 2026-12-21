import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validationSection, validationRowPrefix, groupValidationIssues } from './validation-location'
import { filterValidationListBlockingErrors, filterValidationListItemsByPathPrefix, type ValidationListItem } from '../ui/shared/validation-summary'

const item = (path: string, severity: 'error' | 'warning' = 'error'): ValidationListItem => ({source:'core-kit',issue:{path,severity,code:'TEST',message:'Synthetic diagnostic'}})

test('validation paths respect the kits one-based detour and zero-based nested row conventions', () => {
  assert.equal(validationRowPrefix('inbounds',0),'/inbounds/1')
  assert.equal(validationRowPrefix('outbounds',2),'/outbounds/3')
  assert.equal(validationRowPrefix('routing/rules',0),'/routing/rules/0')
  assert.equal(validationRowPrefix('routing/balancers',1),'/routing/balancers/1')
  assert.equal(validationRowPrefix('dns/servers',0),'/dns/servers/0')
  const issues=[item('/inbounds/1/security'),item('/inbounds/10/tag'),item('/inbounds/1/port','warning')]
  assert.deepEqual(filterValidationListBlockingErrors(filterValidationListItemsByPathPrefix(issues,validationRowPrefix('inbounds',0))),[issues[0]])
})
test('every issue retains its own section or an explicit other group', () => {
  const rows=[item('/routing/rules/0'),item('/routing/balancers/0'),item('/dns/servers/0'),item('/'),item('/raw/patches/0'),item('/inbounds/2')]
  const groups=groupValidationIssues(rows)
  assert.deepEqual([...groups.keys()],['routing','balancers','dns','other','advanced','inbounds'])
  assert.equal([...groups.values()].flat().length,rows.length)
  assert.equal(validationSection('/inbounds/1/settings/secretKey'),'inbounds')
  assert.equal(validationSection('/outbounds/1/settings/peers'),'outbounds')
  assert.equal(validationSection('/outbounds/1/proxySettings/tag'), 'chains')
  assert.equal(validationSection('/outbounds/1/streamSettings/sockopt/dialerProxy'), 'chains')
  assert.equal(validationSection('/outbounds/1/streamSettings/sockopt/mark'), 'outbounds')
  assert.equal(validationSection('/listenPort'),'other')
})
