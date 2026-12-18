import type { SubscriptionTemplateResponse } from '@/shared/api/generated'
import type { TFunction } from 'i18next'

export function subscriptionTemplateTitle(template: Pick<SubscriptionTemplateResponse, 'id' | 'name'>, t: TFunction) {
  return template.name || t('listControls.unnamedTemplate', { id: template.id })
}
