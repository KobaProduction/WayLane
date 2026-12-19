import { useAdmin, hasPermission } from '@/entities/administrator'
import { CORE_CONFIGURATIONS_PATH, coreConfigurationDocumentUrl, isArchivedCoreHint } from '@/entities/core-config'
import PageHeader from '@/shared/ui/page-header'
import { getCoresListUseConfigModal } from '@/shared/lib/dashboardPreferenceStorage'
import { useCommandCreate } from '@/shared/lib/use-command-create'
import { useCallback } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router'

function useCatalogCreate(selected: string | null, onIndex: boolean) {
  const navigate = useNavigate()
  const { admin } = useAdmin()
  const canCreate = hasPermission(admin, 'cores', 'create') && !isArchivedCoreHint(selected)
  const create = useCallback(() => {
    if (!canCreate) return
    if (!selected) return void navigate(CORE_CONFIGURATIONS_PATH + '/new')
    const engine = selected === 'blazecore' ? 'blazecore' : 'xray'
    if (engine === 'xray' && onIndex && getCoresListUseConfigModal()) {
      window.dispatchEvent(new CustomEvent('openCoreDialog'))
      return
    }
    void navigate(coreConfigurationDocumentUrl('new', engine))
  }, [canCreate, navigate, onIndex, selected])
  useCommandCreate('core', create)
  return canCreate ? create : undefined
}

export default function CoresLayout() {
  const { pathname, search } = useLocation()
  const onIndex = pathname === CORE_CONFIGURATIONS_PATH
  const query = new URLSearchParams(search)
  const create = useCatalogCreate(query.get('engine') ?? query.get('kind'), onIndex)
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {onIndex && <PageHeader title="coreConfigurations.title" description="coreConfigurations.description"
        buttonText={create ? 'nodes.infrastructure.createConfiguration' : undefined} onButtonClick={create} />}
      <Outlet />
    </div>
  )
}
