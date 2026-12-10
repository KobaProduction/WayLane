import PageHeader from '@/components/layout/page-header'
import PageTransition from '@/components/layout/page-transition'
import { useAdmin } from '@/hooks/use-admin'
import { getDocsUrl } from '@/utils/docs-url'
import { hasPermission } from '@/utils/rbac'
import { Plus } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router'
import { useCommandCreate } from '@/hooks/use-command-create'
import NodeOnboardingDialog from '@/features/nodes/components/node-onboarding-dialog'
import { getCoresListUseConfigModal } from '@/utils/dashboardPreferenceStorage'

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
    if (location.pathname === '/nodes/cores' && getCoresListUseConfigModal()) {
      window.dispatchEvent(new CustomEvent('openCoreDialog'))
      return
    }
    navigate('/nodes/cores/new')
  }, [canCreateCores, location.pathname, navigate])

  useCommandCreate('node', handleCreateNode)

  useEffect(() => {
    window.addEventListener('openNodeDialog', handleCreateNode)
    return () => window.removeEventListener('openNodeDialog', handleCreateNode)
  }, [handleCreateNode])
  useCommandCreate('core', handleCreateCore)

  const getPageHeaderProps = () => {
    if (location.pathname.startsWith('/nodes/cores')) {
      const blazeLibrary = location.pathname === '/nodes/cores' && new URLSearchParams(location.search).get('engine') === 'blazecore'
      return {
        title: 'nodes.infrastructure.configurations',
        description: 'nodes.infrastructure.configurationsHint',
        buttonIcon: canCreateCores && !blazeLibrary ? Plus : undefined,
        buttonText: canCreateCores && !blazeLibrary ? 'nodes.infrastructure.createConfiguration' : undefined,
        onButtonClick: canCreateCores && !blazeLibrary ? handleCreateCore : undefined,
      }
    }
    if (location.pathname === '/nodes/wireguard') {
      return {
        title: 'nodes.infrastructure.networks',
        description: 'nodes.wireguard.description',
        buttonIcon: undefined,
        buttonText: undefined,
        onButtonClick: undefined,
      }
    }
    if (location.pathname === '/nodes/presets') {
      return { title: 'nodes.presets.title', description: 'nodes.presets.description', buttonIcon: undefined, buttonText: undefined, onButtonClick: undefined }
    }
    if (location.pathname === '/nodes/tokens') {
      return { title: 'nodes.infrastructure.invitations', description: 'nodes.infrastructure.invitationsHint' }
    }
    if (location.pathname === '/nodes/registries') {
      return { title: 'nodes.infrastructure.registries', description: 'nodes.infrastructure.registriesHint' }
    }
    if (location.pathname === '/nodes/logs') {
      return {
        title: 'nodes.logs.title',
        description: 'nodes.logs.description',
        buttonIcon: undefined,
        buttonText: undefined,
        onButtonClick: undefined,
      }
    }
    return {
      title: 'nodes.serversNav',
      description: 'nodes.workspace.listHint',
      buttonIcon: canCreateNodes && canReadNodes ? Plus : undefined,
      buttonText: canCreateNodes && canReadNodes ? 'nodes.addNode' : undefined,
      onButtonClick: canReadNodes && canCreateNodes ? handleCreateNode : undefined,
    }
  }

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col items-start gap-0">
      {!isCoreEditorPage && !isNodeDetailPage && (
        <PageTransition isContentTransition={true}>
          <PageHeader {...getPageHeaderProps()} tutorialUrl={getDocsUrl(location.pathname)} />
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
