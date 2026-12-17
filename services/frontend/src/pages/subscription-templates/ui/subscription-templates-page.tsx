import { useEffect } from 'react'
import { useCommandCreate } from '@/shared/lib/use-command-create'
import { useSubscriptionTemplateCatalog } from '@/features/manage-subscription-templates'
import { SubscriptionTemplateCatalog } from '@/widgets/subscription-template-catalog'

export default function SubscriptionTemplatesPage() {
  const model = useSubscriptionTemplateCatalog()
  const { openCreate } = model
  useEffect(() => {
    window.addEventListener('openSubscriptionTemplateDialog', openCreate)
    return () => window.removeEventListener('openSubscriptionTemplateDialog', openCreate)
  }, [openCreate])
  useCommandCreate('template', openCreate)
  return <SubscriptionTemplateCatalog model={model} />
}
