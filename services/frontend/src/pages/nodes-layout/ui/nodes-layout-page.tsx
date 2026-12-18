import PageHeader from '@/shared/ui/page-header'
import PageTransition from '@/shared/ui/page-transition'
import { useAdmin } from '@/entities/administrator'
import { getDocsUrl } from '@/shared/lib/docs-url'
import { hasPermission } from '@/entities/administrator'
import { Plus } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router'
import { useCommandCreate } from '@/shared/lib/use-command-create'
import { NodeOnboardingDialog } from '@/features/register-node'
import { getCoresListUseConfigModal } from '@/shared/lib/dashboardPreferenceStorage'

const nodeSectionHeaders: Record<string, { title: string; description: string }> = {
  '/nodes/wireguard': { title: 'nodes.infrastructure.networks', description: 'nodes.wireguard.description' },
  '/nodes/presets': { title: 'nodes.presets.blocks.catalogName', description: 'nodes.presets.blocks.description' },
  '/nodes/tokens': { title: 'nodes.infrastructure.invitations', description: 'nodes.infrastructure.invitationsHint' },
  '/nodes/registries': { title: 'nodes.infrastructure.registries', description: 'nodes.infrastructure.registriesHint' },
  '/nodes/logs': { title: 'nodes.logs.title', description: 'nodes.logs.description' },
}

function headerAction(enabled: boolean, text: string, handler: () => void) {
  return enabled ? { buttonIcon: Plus, buttonText: text, onButtonClick: handler } : {}
}

interface CreateHeaderActions {
  canCreateCores: boolean
  canCreateNode: boolean
  handleCreateCore: () => void
  handleCreateNode: () => void
}

function isNumericCoreCatalog(path: string, search: string) {
  const engine = new URLSearchParams(search).get('engine')
  return path === '/nodes/cores' && (engine === null || engine === 'xray')
}

function nodePageHeader(path: string, search: string, actions: CreateHeaderActions) {
  if (path.startsWith('/nodes/cores')) {
    const showCreate = actions.canCreateCores && (path !== '/nodes/cores' || isNumericCoreCatalog(path, search))
    return {
      title: 'nodes.infrastructure.configurations',
      description: 'nodes.infrastructure.configurationsHint',
      ...headerAction(showCreate, 'nodes.infrastructure.createConfiguration', actions.handleCreateCore),
    }
  }

  return nodeSectionHeaders[path] ?? {
    title: 'nodes.serversNav',
    description: 'nodes.workspace.listHint',
    ...headerAction(actions.canCreateNode, 'nodes.addNode', actions.handleCreateNode),
  }
}

const Settings = () => {
  const location = useLocation()
  const navigate = useNavigate()
  const { admin } = useAdmin()
  const canReadNodes = hasPermission(admin, 'nodes', 'read')
  const canCreateNodes = hasPermission(admin, 'nodes', 'create')
  const canCreateCores = hasPermission(admin, 'cores', 'create')
  const [createDialogOpen, setCreateDialogOpen] = useState(false)
  const isCoreEditorPage = /^\/nodes\/cores\/[^/]+$/.test(location.pathname)
  const isNodeDetailPage = location.pathname.startsWith('/nodes/registry/')

  // A route change must never keep the onboarding modal above the logs/core
  // pages. Those views are independent operator tasks.
  useEffect(() => {
    if (location.pathname !== '/nodes') setCreateDialogOpen(false)
  }, [location.pathname])

  const handleCreateNode = useCallback(() => {
    if (!canReadNodes || !canCreateNodes) return
    setCreateDialogOpen(true)
  }, [canCreateNodes, canReadNodes])

  const handleCreateCore = useCallback(() => {
    if (!canCreateCores) return
    const engine = new URLSearchParams(location.search).get('engine')
    if (location.pathname === '/nodes/cores' && (engine === 'wg' || engine === 'legacy')) return
    if (location.pathname === '/nodes/cores' && engine === 'blazecore') {
      navigate('/nodes/cores/new?engine=blazecore')
      return
    }
    if (isNumericCoreCatalog(location.pathname, location.search) && getCoresListUseConfigModal()) {
      window.dispatchEvent(new CustomEvent('openCoreDialog'))
      return
    }
    navigate('/nodes/cores/new')
  }, [canCreateCores, location.pathname, location.search, navigate])

  useCommandCreate('node', handleCreateNode)

  useEffect(() => {
    window.addEventListener('openNodeDialog', handleCreateNode)
    return () => window.removeEventListener('openNodeDialog', handleCreateNode)
  }, [handleCreateNode])
  useCommandCreate('core', handleCreateCore)

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col items-start gap-0">
      {!isCoreEditorPage && !isNodeDetailPage && (
        <PageTransition isContentTransition={true}>
          <PageHeader {...nodePageHeader(location.pathname, location.search, { canCreateCores, canCreateNode: canReadNodes && canCreateNodes, handleCreateCore, handleCreateNode })} tutorialUrl={getDocsUrl(location.pathname)} />
        </PageTransition>
      )}
      <div className="flex min-h-0 w-full flex-1 flex-col">
        {(isCoreEditorPage || location.pathname === '/nodes/presets') ? <Outlet /> : (
          <PageTransition isContentTransition={true} className="flex min-h-0 flex-1 flex-col">
            <Outlet />
          </PageTransition>
        )}
        {canReadNodes && canCreateNodes && (
          <NodeOnboardingDialog
            open={createDialogOpen}
            onOpenChange={setCreateDialogOpen}
            onCreated={() => window.dispatchEvent(new Event('waylane:nodes-refresh'))}
          />
        )}
      </div>
    </div>
  )
}

export default Settings
