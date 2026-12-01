import { Spinner } from '@/components/common/spinner'
import { LoadingSpinner } from '@/components/common/loading-spinner'
import PageHeader from '@/components/layout/page-header'
import { getDocsUrl } from '@/utils/docs-url'
import { useAdmin } from '@/hooks/use-admin'
import { hasPermission } from '@/utils/rbac'
import { cn } from '@/lib/utils'
import {
  Activity,
  Cpu,
  Database,
  FileCode2,
  FileUser,
  ListTodo,
  Logs,
  KeyRound,
  LucideIcon,
  Network,
  Palette,
  Settings as SettingsIcon,
  Share2,
  Webhook,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useLocation } from 'react-router'

type TabDef = { id: string; labelKey: string; icon: LucideIcon; url: string }

const NODES_TABS: TabDef[] = [
  { id: 'nodes.title', labelKey: 'nodes.title', icon: Share2, url: '/nodes' },
  { id: 'core', labelKey: 'core', icon: Cpu, url: '/nodes/cores' },
  { id: 'nodes.presets.title', labelKey: 'nodes.presets.title', icon: FileCode2, url: '/nodes/presets' },
  { id: 'nodes.wireguard.title', labelKey: 'nodes.wireguard.title', icon: Network, url: '/nodes/wireguard' },
  { id: 'nodes.tokens.title', labelKey: 'nodes.tokens.title', icon: KeyRound, url: '/nodes/tokens' },
  { id: 'nodes.logs.title', labelKey: 'nodes.logs.title', icon: Logs, url: '/nodes/logs' },
]

const SETTINGS_SUDO_TABS: TabDef[] = [
  { id: 'general', labelKey: 'settings.general.title', icon: SettingsIcon, url: '/settings/general' },
  { id: 'trafficAccounting', labelKey: 'settings.trafficAccounting.title', icon: Activity, url: '/settings/traffic-accounting' },
  { id: 'subscriptions', labelKey: 'settings.subscriptions.title', icon: ListTodo, url: '/settings/subscriptions' },
  { id: 'webhook', labelKey: 'settings.webhook.title', icon: Webhook, url: '/settings/webhook' },
  { id: 'cleanup', labelKey: 'settings.cleanup.title', icon: Database, url: '/settings/cleanup' },
  { id: 'theme', labelKey: 'theme.title', icon: Palette, url: '/settings/theme' },
]

const SETTINGS_NON_SUDO_TABS: TabDef[] = [{ id: 'theme', labelKey: 'theme.title', icon: Palette, url: '/settings/theme' }]

const TEMPLATES_TABS: TabDef[] = [
  { id: 'templates.subscriptionTemplates', labelKey: 'templates.subscriptionTemplates', icon: FileUser, url: '/templates/subscriptions' },
  { id: 'templates.clientTemplates', labelKey: 'templates.clientTemplates', icon: FileCode2, url: '/templates/client' },
]

function nodesActiveTabId(pathname: string): string {
  if (pathname.startsWith('/nodes/cores')) return 'core'
  if (pathname.startsWith('/nodes/presets')) return 'nodes.presets.title'
  if (pathname.startsWith('/nodes/wireguard')) return 'nodes.wireguard.title'
  if (pathname.startsWith('/nodes/tokens')) return 'nodes.tokens.title'
  if (pathname.startsWith('/nodes/logs')) return 'nodes.logs.title'
  return 'nodes.title'
}

function nodesHeader(pathname: string): { title: string; description: string } {
  if (pathname.startsWith('/nodes/cores')) {
    return { title: 'settings.cores.title', description: 'settings.cores.description' }
  }
  if (pathname.startsWith('/nodes/presets')) {
    return { title: 'nodes.presets.title', description: 'nodes.presets.description' }
  }
  if (pathname.startsWith('/nodes/wireguard')) {
    return { title: 'nodes.wireguard.title', description: 'nodes.wireguard.description' }
  }
  if (pathname.startsWith('/nodes/tokens')) {
    return { title: 'nodes.tokens.title', description: 'nodes.tokens.description' }
  }
  if (pathname.startsWith('/nodes/logs')) {
    return { title: 'nodes.logs.title', description: 'nodes.logs.description' }
  }
  return { title: 'nodes.title', description: 'nodes.controlDescription' }
}

function settingsActiveTabId(pathname: string, tabs: TabDef[]): string {
  const hit = tabs.find(t => pathname === t.url)
  return hit?.id ?? tabs[0].id
}

function templatesHeader(pathname: string): { title: string; description: string } {
  if (pathname === '/templates/client') {
    return { title: 'clientTemplates.title', description: 'clientTemplates.description' }
  }
  return { title: 'templates.title', description: 'templates.description' }
}

function TabStripPlaceholder({ tabs, activeId }: { tabs: TabDef[]; activeId: string }) {
  const { t } = useTranslation()
  return (
    <div className="scrollbar-hide flex overflow-x-auto border-b px-4 lg:flex-wrap">
      {tabs.map(tab => {
        const Icon = tab.icon
        const isActive = activeId === tab.id
        return (
          <div key={tab.id} className={cn('relative shrink-0 px-3 py-2 text-sm font-medium whitespace-nowrap', isActive ? 'border-primary text-foreground border-b-2' : 'text-muted-foreground')}>
            <div className="flex items-center gap-1.5">
              <Icon className="h-4 w-4 shrink-0" aria-hidden />
              {tab.id === 'core' ? (
                <>
                  <span className="hidden sm:inline">{t(tab.labelKey)}</span>
                  <span className="sm:hidden">{t('settings.cores.title')}</span>
                </>
              ) : (
                <span>{t(tab.labelKey)}</span>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

function ContentSpinner() {
  return (
    <div className="flex min-h-48 flex-1 flex-col items-center justify-center gap-3 px-4 py-10">
      <Spinner size="large" />
    </div>
  )
}

function NodesTabbedFallback({ pathname }: { pathname: string }) {
  const header = nodesHeader(pathname)
  const activeId = nodesActiveTabId(pathname)
  return (
    <div className="flex min-h-0 w-full flex-1 flex-col items-start gap-0">
      <PageHeader title={header.title} description={header.description} tutorialUrl={getDocsUrl(pathname)} />
      <div className="flex min-h-0 w-full flex-1 flex-col">
        <TabStripPlaceholder tabs={NODES_TABS} activeId={activeId} />
        <ContentSpinner />
      </div>
    </div>
  )
}

function SettingsTabbedFallback({ pathname, isSudo }: { pathname: string; isSudo: boolean }) {
  const { t } = useTranslation()
  const tabs = isSudo ? SETTINGS_SUDO_TABS : SETTINGS_NON_SUDO_TABS
  const activeId = settingsActiveTabId(pathname, tabs)
  return (
    <div className="flex w-full flex-col items-start gap-0">
      <PageHeader title={t(`settings.${activeId}.title`)} description="manageSettings" tutorialUrl={getDocsUrl(pathname)} />
      <div className="relative w-full">
        <div className="flex w-full min-w-0 flex-col">
          <TabStripPlaceholder tabs={tabs} activeId={activeId} />
          <ContentSpinner />
        </div>
      </div>
    </div>
  )
}

function TemplatesTabbedFallback({ pathname }: { pathname: string }) {
  const header = templatesHeader(pathname)
  const activeId = pathname === '/templates/client' ? 'templates.clientTemplates' : 'templates.subscriptionTemplates'
  return (
    <div className="flex w-full flex-col items-start gap-0">
      <PageHeader title={header.title} description={header.description} tutorialUrl={getDocsUrl(pathname)} />
      <div className="w-full">
        <TabStripPlaceholder tabs={TEMPLATES_TABS} activeId={activeId} />
        <ContentSpinner />
      </div>
    </div>
  )
}

/**
 * Suspense fallback for lazy tabbed layouts: real tab chrome + compact spinner (not full-screen).
 * Mirrors `_dashboard.nodes`, `_dashboard.settings`, `_dashboard.templates`.
 */
export function TabbedRouteSuspenseFallback() {
  const { pathname } = useLocation()
  const { admin } = useAdmin()
  const canUseSettings = (hasPermission(admin, 'settings', 'read') || hasPermission(admin, 'settings', 'read_general')) && hasPermission(admin, 'settings', 'update')

  if (pathname.startsWith('/nodes')) {
    return <NodesTabbedFallback pathname={pathname} />
  }
  if (pathname.startsWith('/settings')) {
    return <SettingsTabbedFallback pathname={pathname} isSudo={canUseSettings} />
  }
  if (pathname.startsWith('/templates')) {
    return <TemplatesTabbedFallback pathname={pathname} />
  }

  return <LoadingSpinner />
}
