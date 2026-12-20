import PageHeader from '@/shared/ui/page-header'
import PageTransition from '@/shared/ui/page-transition'
import { useAdmin } from '@/entities/administrator'
import { getDocsUrl } from '@/shared/lib/docs-url'
import { canReadNodeConnections, hasPermission } from '@/entities/administrator'
import { Logs, Network, Plus, Server } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { SectionLinks } from '@/shared/ui/section-links'
import { useCallback, useEffect, useState } from 'react'
import { Outlet, useLocation } from 'react-router'
import { useCommandCreate } from '@/shared/lib/use-command-create'
import { NodeOnboardingDialog } from '@/features/register-node'

function NodeSections({ path }: { path: string }) {
  const { t } = useTranslation()
  const { admin } = useAdmin()
  if (!['/nodes', '/nodes/logs', '/nodes/connections'].includes(path)) return null
  return <div className="px-4">
    <SectionLinks label={t('nodes.infrastructure.title')} items={[
      { to: '/nodes', label: t('nodes.directoryTitle'), icon: Server, active: path === '/nodes', visible: hasPermission(admin, 'nodes', 'read') },
      { to: '/nodes/logs', label: t('nodes.logs.title'), icon: Logs, active: path === '/nodes/logs', visible: hasPermission(admin, 'nodes', 'logs') },
      { to: '/nodes/connections', label: t('connections.title'), icon: Network, active: path === '/nodes/connections', visible: canReadNodeConnections(admin) },
    ]} />
  </div>
}

const nodeSectionHeaders: Record<string, { title: string; description: string }> = {
  '/nodes/tokens': { title: 'nodes.infrastructure.invitations', description: 'nodes.infrastructure.invitationsHint' },
  '/nodes/registries': { title: 'nodes.infrastructure.registries', description: 'nodes.infrastructure.registriesHint' },
  '/nodes/logs': { title: 'nodes.logs.title', description: '' },
  '/nodes/connections': { title: 'connections.title', description: '' },
}

function headerAction(enabled: boolean, text: string, handler: () => void) {
  return enabled ? { buttonIcon: Plus, buttonText: text, onButtonClick: handler } : {}
}

function nodePageHeader(path: string, canCreateNode: boolean, createNode: () => void) {
  return nodeSectionHeaders[path] ?? {
    title: 'nodes.directoryTitle',
    description: '',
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
        <NodeSections path={location.pathname} />
        <PageTransition isContentTransition={true} className="flex min-h-0 flex-1 flex-col">
          <Outlet />
        </PageTransition>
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
