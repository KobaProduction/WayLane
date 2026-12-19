import { Suspense, type ReactElement } from 'react'
import { useAdmin } from '@/entities/administrator'
import { getCurrentAdmin, getGetCurrentAdminQueryKey, type AdminDetails } from '@/shared/api/generated'
import { queryClient } from '@/shared/lib/query-client'
import { hasPermission } from '@/entities/administrator'
import { createHashRouter, Navigate, redirect, useLocation, type LoaderFunctionArgs, type RouteObject } from 'react-router'
import { LoadingSpinner } from '@/shared/ui/loading-spinner'
import { RouteErrorPage } from '@/app/routing/error-page'
import { TabbedRouteSuspenseFallback } from '@/app/routing/tabbed-route-suspense-fallback'
import { lazyWithChunkRecovery } from './browser/chunk-recovery'
import { archiveSettingsPath, statisticsLandingPath, statisticsSections } from './routing/statistics-paths'
import { canonicalCoreConfigurationPath, coreConfigurationsRoot } from './routing/core-configuration-path'
import { isAuthenticationError } from '@/shared/lib/error-utils'
// Replace direct imports with lazy imports for route-level components
const CoresLayout = lazyWithChunkRecovery(() => import('@/pages/cores-layout'))
const ManagementApprovals = lazyWithChunkRecovery(() => import('@/pages/management-approvals'))
const CoresIndex = lazyWithChunkRecovery(() => import('@/pages/core-catalog'))
const CoresCoreEditorRoute = lazyWithChunkRecovery(() => import('@/pages/core-editor'))
const ThemePage = lazyWithChunkRecovery(() => import('@/pages/settings-theme'))
const DashboardLayout = lazyWithChunkRecovery(() => import('@/app/shell/dashboard-layout'))
const Dashboard = lazyWithChunkRecovery(() => import('@/pages/dashboard'))
const AdminsPage = lazyWithChunkRecovery(() => import('@/pages/admins'))
const AdminRolesPage = lazyWithChunkRecovery(() => import('@/pages/admin-roles'))
const ApiKeysPage = lazyWithChunkRecovery(() => import('@/pages/api-keys'))
const TlsPresetsPage = lazyWithChunkRecovery(() => import('@/pages/tls-presets'))
const Groups = lazyWithChunkRecovery(() => import('@/pages/groups'))
const Hosts = lazyWithChunkRecovery(() => import('@/pages/hosts'))
const HostBalancers = lazyWithChunkRecovery(() => import('@/pages/host-balancers'))
const Nodes = lazyWithChunkRecovery(() => import('@/pages/nodes-layout'))
const NodesPage = lazyWithChunkRecovery(() => import('@/pages/nodes'))
const NodeDetailPage = lazyWithChunkRecovery(() => import('@/pages/node-detail'))
const NodeLogs = lazyWithChunkRecovery(() => import('@/pages/node-logs'))
const NodeTokens = lazyWithChunkRecovery(() => import('@/pages/node-tokens'))
const NodeRegistries = lazyWithChunkRecovery(() => import('@/pages/node-registries'))
const XrayPresets = lazyWithChunkRecovery(() => import('@/pages/node-presets'))
const Settings = lazyWithChunkRecovery(() => import('@/pages/settings'))
const CleanupSettings = lazyWithChunkRecovery(() => import('@/pages/settings-cleanup'))
const GeneralSettings = lazyWithChunkRecovery(() => import('@/pages/settings-general'))
const TrafficAccounting = lazyWithChunkRecovery(() => import('@/pages/settings-traffic-accounting'))
const SubscriptionAccess = lazyWithChunkRecovery(() => import('@/pages/subscription-access'))
const WebhookSettings = lazyWithChunkRecovery(() => import('@/pages/settings-webhook'))
const Statistics = lazyWithChunkRecovery(() => import('@/pages/statistics'))
const ArchivePreferences = lazyWithChunkRecovery(() => import('@/pages/statistics')
  .then(module => ({ default: module.ArchivePreferencesPage })))
const TemplatesLayout = lazyWithChunkRecovery(() => import('@/pages/templates'))
const SubscriptionTemplates = lazyWithChunkRecovery(() => import('@/pages/subscription-templates'))
const ClientTemplates = lazyWithChunkRecovery(() => import('@/pages/client-templates'))
const Subscriptions = lazyWithChunkRecovery(() => import('@/pages/subscriptions'))
const Login = lazyWithChunkRecovery(() => import('@/pages/login'))

// Component to handle default settings routing based on user permissions
function SettingsIndex() {
  const { admin } = useAdmin()
  const canUpdateSettings = hasPermission(admin, 'settings', 'update')
  const canSeeGeneral = hasPermission(admin, 'settings', 'read_general') && canUpdateSettings
  const defaultPath = canSeeGeneral ? '/settings/general' : '/settings/theme'

  return <Navigate to={defaultPath} replace />
}

function StatisticsEntry() {
  const { admin } = useAdmin()
  const destination = statisticsLandingPath(admin)
  if (!destination) return <Navigate to="/settings/theme" replace />
  return <Navigate to={destination} replace />
}

function OldCoreConfigurationsBookmark() {
  const { pathname, search, hash } = useLocation()
  return <Navigate to={{ pathname: canonicalCoreConfigurationPath(pathname), search, hash }} replace />
}

function TemplatesIndex() {
  const { admin } = useAdmin()
  const defaultPath = hasPermission(admin, 'templates', 'read') ? '/templates/subscriptions' : hasPermission(admin, 'client_templates', 'read') ? '/templates/client' : '/settings/theme'

  return <Navigate to={defaultPath} replace />
}

async function fetchAdminLoader({ request }: LoaderFunctionArgs): Promise<AdminDetails> {
  try {
    const admin = await getCurrentAdmin({ signal: request.signal })
    if (!request.signal.aborted) queryClient.setQueryData(getGetCurrentAdminQueryKey(), admin)
    return admin
  } catch (error) {
    if (isAuthenticationError(error)) {
      throw redirect('/login')
    }

    throw error
  }
}

function withRouteSuspense(element: ReactElement, fallback = <LoadingSpinner />) {
  return <Suspense fallback={fallback}>{element}</Suspense>
}
const accessPanels = ['clients', 'response-policies', 'hwid', 'browser', 'webhooks', 'simulator'] as const

export const router = createHashRouter([
  {
    hydrateFallbackElement: <LoadingSpinner />,
    element: withRouteSuspense(<DashboardLayout />),
    errorElement: withRouteSuspense(<RouteErrorPage />),
    loader: fetchAdminLoader,
    children: [
      {
        path: '/',
        index: true,
        element: withRouteSuspense(<Dashboard />),
      },
      {
        path: '/subscriptions',
        element: withRouteSuspense(<Subscriptions />),
      },
      {
        path: '/subscriptions/access',
        element: withRouteSuspense(<SubscriptionAccess />),
        children: [
          ...accessPanels.map(path => ({ path, element: null })),
          { path: 'notifications', element: withRouteSuspense(<WebhookSettings />) },
        ],
      },
      {
        path: '/statistics',
        element: <StatisticsEntry />,
      },
      ...statisticsSections.map(section => ({ path: section.path, element: withRouteSuspense(<Statistics />) })),
      {
        path: archiveSettingsPath,
        element: withRouteSuspense(<ArchivePreferences />),
      },
      {
        path: '/subscriptions/hosts',
        element: withRouteSuspense(<Hosts />),
      },
      {
        path: '/subscriptions/hosts/balancers',
        element: withRouteSuspense(<HostBalancers />),
      },
      {
        path: coreConfigurationsRoot,
        element: withRouteSuspense(<CoresLayout />),
        children: [
          { index: true, element: withRouteSuspense(<CoresIndex />) },
          { path: 'approvals', element: withRouteSuspense(<ManagementApprovals />) },
          { path: ':coreId', element: withRouteSuspense(<CoresCoreEditorRoute />) },
        ],
      },
      {
        path: '/nodes/cores/*',
        element: <OldCoreConfigurationsBookmark />,
      },
      {
        path: '/nodes',
        element: withRouteSuspense(<Nodes />, <TabbedRouteSuspenseFallback />),
        children: [
          {
            path: '/nodes',
            element: withRouteSuspense(<NodesPage />),
          },
          {
            path: '/nodes/presets',
            element: withRouteSuspense(<XrayPresets />),
          },
          {
            path: '/nodes/tokens',
            element: withRouteSuspense(<NodeTokens />),
          },
          {
            path: '/nodes/registries',
            element: withRouteSuspense(<NodeRegistries />),
          },
          {
            path: '/nodes/logs',
            element: withRouteSuspense(<NodeLogs />),
          },
          {
            path: '/nodes/wireguard',
            element: <Navigate to="/nodes" replace />,
          },
          {
            path: '/nodes/registry/:nodeUuid',
            element: withRouteSuspense(<NodeDetailPage />),
          },
        ],
      },
      {
        path: '/subscriptions/groups',
        element: withRouteSuspense(<Groups />),
      },
      {
        path: '/templates',
        element: withRouteSuspense(<TemplatesLayout />, <TabbedRouteSuspenseFallback />),
        children: [
          {
            index: true,
            element: <TemplatesIndex />,
          },
          {
            path: '/templates/subscriptions',
            element: withRouteSuspense(<SubscriptionTemplates />),
          },
          {
            path: '/templates/client',
            element: withRouteSuspense(<ClientTemplates />),
          },
        ],
      },
      {
        path: '/admins',
        element: withRouteSuspense(<AdminsPage />),
      },
      {
        path: '/admin-roles',
        element: withRouteSuspense(<AdminRolesPage />),
      },
      {
        path: '/tls-presets',
        element: withRouteSuspense(<TlsPresetsPage />),
      },
      {
        path: '/api-keys',
        element: withRouteSuspense(<ApiKeysPage />),
      },
      {
        path: '/settings',
        element: withRouteSuspense(<Settings />, <TabbedRouteSuspenseFallback />),
        children: [
          {
            path: '/settings',
            index: true,
            element: withRouteSuspense(<SettingsIndex />),
          },
          {
            path: '/settings/general',
            element: withRouteSuspense(<GeneralSettings />),
          },
          {
            path: '/settings/traffic-accounting',
            element: withRouteSuspense(<TrafficAccounting />),
          },
          {
            path: '/settings/cleanup',
            element: withRouteSuspense(<CleanupSettings />),
          },
          {
            path: '/settings/theme',
            element: withRouteSuspense(<ThemePage />),
          },
        ],
      },
      {
        path: 'theme',
        element: withRouteSuspense(<ThemePage />),
      },
    ],
  },
  {
    path: '/login',
    hydrateFallbackElement: <LoadingSpinner />,
    element: withRouteSuspense(<Login />),
    errorElement: withRouteSuspense(<RouteErrorPage />),
  },
] as RouteObject[])
