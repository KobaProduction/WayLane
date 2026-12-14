import { SubscriptionWebhooks } from '@/features/subscriptions/components/subscription-device-admission'

export default function SubscriptionWebhooksPage() {
  return (
    <div className="w-full min-w-0 px-4 pb-6 pt-4" data-testid="subscription-webhooks-page">
      <SubscriptionWebhooks />
    </div>
  )
}
