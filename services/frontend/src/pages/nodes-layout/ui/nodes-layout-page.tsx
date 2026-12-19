import PageHeader from '@/shared/ui/page-header'
import PageTransition from '@/shared/ui/page-transition'
import { useAdmin } from '@/entities/administrator'
import { getDocsUrl } from '@/shared/lib/docs-url'
import { hasPermission } from '@/entities/administrator'
import { Plus } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Outlet, useLocation } from 'react-router'
import { useCommandCreate } from '@/shared/lib/use-command-create'
import { NodeOnboardingDialog } from '@/features/register-node'

const nodeSectionHeaders: Record<string, { title: string; description: string }> = {
  '/nodes/presets': { title: 'nodes.presets.blocks.catalogName', description: 'nodes.presets.blocks.description' },
  '/nodes/tokens': { title: 'nodes.infrastructure.invitations', description: 'nodes.infrastructure.invitationsHint' },
  '/nodes/registries': { title: 'nodes.infrastructure.registries', description: 'nodes.infrastructure.registriesHint' },
  '/nodes/logs': { title: 'nodes.logs.title', description: 'nodes.logs.description' },
}

function headerAction(enabled: boolean, text: string, handler: () => void) {
  return enabled ? { buttonIcon: Plus, buttonText: text, onButtonClick: handler } : {}
}

function nodePageHeader(path: string, canCreateNode: boolean, createNode: () => void) {
  return nodeSectionHeaders[path] ?? {
    title: 'nodes.directoryTitle',
    description: 'nodes.workspace.listHint',
    ...headerAction(canCreateNode, 'nodes.addNode', createNode),
  }
}

const NodesLayout = () => {
  const location = useLocation()
  const { admin } = useAdmin()
  const canReadNodes = hasPermission(admin, 'nodes', 'read')
  const canCreateNodes = hasPermission(admin, 'nodes', 'create')
  const [createDialogOpen, setCreateDialogOpen] = useState(false)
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

  useCommandCreate('node', handleCreateNode)

  useEffect(() => {
    window.addEventListener('openNodeDialog', handleCreateNode)
    return () => window.removeEventListener('openNodeDialog', handleCreateNode)
  }, [handleCreateNode])

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col items-start gap-0">
      {!isNodeDetailPage && (
        <PageTransition isContentTransition={true}>
          <PageHeader {...nodePageHeader(location.pathname, canReadNodes && canCreateNodes, handleCreateNode)} tutorialUrl={getDocsUrl(location.pathname)} />
        </PageTransition>
      )}
      <div className="flex min-h-0 w-full flex-1 flex-col">
        {(location.pathname === '/nodes/presets') ? <Outlet /> : (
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

export default NodesLayout
