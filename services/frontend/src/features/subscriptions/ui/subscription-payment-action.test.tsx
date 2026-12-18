import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createInstance } from 'i18next'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import type { CommercialEntitlement } from '../model/product-subscriptions'
import { SubscriptionPaymentAction } from './subscription-payment-action'

for (const lng of ['ru', 'en', 'fa', 'zh']) {
  test(`subscription detail explains payment without suggesting a checkout in ${lng}`, async () => {
    const translation = JSON.parse(readFileSync(`public/statics/locales/${lng}.json`, 'utf8'))
    const i18n = createInstance()
    await i18n.init({ lng, resources: { [lng]: { translation } } })
    const render = (entitlement: CommercialEntitlement) => renderToStaticMarkup(
      <I18nextProvider i18n={i18n}><SubscriptionPaymentAction item={{ entitlement }} /></I18nextProvider>,
    )
    const notice = render('payment_required')
    assert.ok(translation.subscriptionOperator.paymentUnavailable?.trim())
    assert.ok(notice.includes(translation.subscriptionOperator.paymentUnavailable))
    assert.doesNotMatch(notice, /<(?:a|button|form)\b/)
    for (const other of ['active', 'expired', 'cancelled', 'suspended'] as const) assert.equal(render(other), '')
  })
}
