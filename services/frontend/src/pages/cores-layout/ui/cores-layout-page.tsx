import { useAdmin, canCreateCoreDocument } from '@/entities/administrator'
import { CORE_CONFIGURATIONS_PATH, isArchivedCoreHint } from '@/entities/core-config'
import PageHeader from '@/shared/ui/page-header'
import { SectionLinks } from '@/shared/ui/section-links'
import { Cpu, FileCode2, Lock } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useCommandCreate } from '@/shared/lib/use-command-create'
import { useCallback } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router'

function useCatalogCreate(selected: string | null) {
  const navigate = useNavigate()
  const { admin } = useAdmin()
  const canCreate = canCreateCoreDocument(admin) && !isArchivedCoreHint(selected)
  const create = useCallback(() => {
    if (canCreate) void navigate(CORE_CONFIGURATIONS_PATH + '/new')
  }, [canCreate, navigate])
  useCommandCreate('core', create)
  return canCreate ? create : undefined
}

const sections = [
  { to: CORE_CONFIGURATIONS_PATH, label: 'coreConfigurations.configs', icon: Cpu },
  { to: '/nodes/presets', label: 'coreConfigurations.presets', icon: FileCode2 },
  { to: '/tls-presets', label: 'nodes.tlsNav', icon: Lock },
]

export default function CoresLayout() {
  const { t } = useTranslation()
  const { pathname, search } = useLocation()
  const path = pathname.replace(/\/+$/, '')
  const onIndex = path === CORE_CONFIGURATIONS_PATH
  const query = new URLSearchParams(search)
  const archived = onIndex && query.get('archive') === '1' && !query.get('engine') && !query.get('kind')
  const create = useCatalogCreate(query.get('engine') ?? query.get('kind'))
  const items = sections.map(section => ({ ...section, active: path === section.to, visible: true, label: t(section.label) }))
  const canCreate = onIndex && !archived && create
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {items.some(item => item.active) && <>
        <PageHeader title={archived ? 'vpnLibrary.archiveTitle' : 'coreConfigurations.title'}
          className="max-sm:flex-col max-sm:gap-2"
          buttonText={canCreate ? 'nodes.infrastructure.createConfiguration' : undefined} onButtonClick={create} />
        <div className="px-4"><SectionLinks label={t('coreConfigurations.title')} items={items} /></div>
      </>}
      <Outlet />
    </div>
  )
}
