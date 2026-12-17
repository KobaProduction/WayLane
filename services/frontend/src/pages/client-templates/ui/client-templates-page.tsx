import { useEffect } from 'react'
import { useClientTemplateCatalog } from '@/features/manage-client-templates'
import { ClientTemplateCatalog } from '@/widgets/client-template-catalog'

export default function ClientTemplatesPage() {
  const model = useClientTemplateCatalog()
  const { openCreate } = model
  useEffect(() => {
    window.addEventListener('openClientTemplateDialog', openCreate)
    return () => window.removeEventListener('openClientTemplateDialog', openCreate)
  }, [openCreate])
  return <ClientTemplateCatalog model={model} />
}
