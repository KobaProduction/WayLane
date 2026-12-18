import { useCommandCreate } from '@/shared/lib/use-command-create'
import { useSubscriptionTemplateCatalog } from '@/features/manage-subscription-templates'
import { SubscriptionTemplateCatalog } from '@/widgets/subscription-template-catalog'

export default function SubscriptionTemplatesPage() {
  const model = useSubscriptionTemplateCatalog()
  const { openCreate } = model
  useCommandCreate('template', openCreate)
  return <SubscriptionTemplateCatalog model={model} />
}
