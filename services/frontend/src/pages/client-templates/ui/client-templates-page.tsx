import { useClientTemplateCatalog } from '@/features/manage-client-templates'
import { ClientTemplateCatalog } from '@/widgets/client-template-catalog'

export default function ClientTemplatesPage() {
  const model = useClientTemplateCatalog()
  return <ClientTemplateCatalog model={model} />
}
