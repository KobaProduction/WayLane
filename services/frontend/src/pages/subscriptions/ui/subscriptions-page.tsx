import { Plus } from 'lucide-react'
import PageHeader from '@/shared/ui/page-header'
import { Separator } from '@/shared/ui/separator'
import { useCommandCreate } from '@/shared/lib/use-command-create'
import { useSubscriptionCatalog } from '@/features/subscriptions'
import { SubscriptionCatalog } from '@/widgets/subscription-catalog'

export default function SubscriptionsPage() {
  const catalog = useSubscriptionCatalog()
  const { canCreate, openCreate } = catalog
  useCommandCreate('subscription', openCreate)

  return (
    <div className="flex w-full flex-col gap-3">
      <PageHeader title="subscriptions" description="subscriptionsDescription" buttonText={canCreate ? 'createSubscription' : undefined} buttonIcon={Plus} onButtonClick={canCreate ? openCreate : undefined} />
      <Separator />
      <SubscriptionCatalog model={catalog} />
    </div>
  )
}
