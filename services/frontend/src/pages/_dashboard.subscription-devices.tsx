import type { ComponentProps } from 'react'
import { SubscriptionWebhooks } from '@/features/subscriptions/components/subscription-device-admission'

export default function SubscriptionWebhooksPage(props: ComponentProps<typeof SubscriptionWebhooks>) {
  return <div data-testid="subscription-webhooks-page"><SubscriptionWebhooks {...props} /></div>
}
