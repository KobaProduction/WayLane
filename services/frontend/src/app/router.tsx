import { Suspense, type ReactElement } from 'react'
import { useAdmin } from '@/entities/administrator'
import { getCurrentAdmin } from '@/shared/api/generated'
import { hasPermission } from '@/entities/administrator'
import { createHashRouter, Navigate, RouteObject, useLocation } from 'react-router'
import { LoadingSpinner } from '@/shared/ui/loading-spinner'
import { RouteErrorPage } from '@/app/routing/error-page'
import { TabbedRouteSuspenseFallback } from '@/app/routing/tabbed-route-suspense-fallback'
import { lazyWithChunkRecovery } from '@/shared/lib/chunk-recovery'
import { isAuthenticationError } from '@/shared/lib/error-utils'
// Replace direct imports with lazy imports for route-level components
const CoresLayout = lazyWithChunkRecovery(() => import('@/pages/cores-layout'))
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
const Nodes = lazyWithChunkRecovery(() => import('@/pages/nodes-layout'))
const NodesPage = lazyWithChunkRecovery(() => import('@/pages/nodes'))
const NodeDetailPage = lazyWithChunkRecovery(() => import('@/pages/node-detail'))
const NodeLogs = lazyWithChunkRecovery(() => import('@/pages/node-logs'))
const NodeTokens = lazyWithChunkRecovery(() => import('@/pages/node-tokens'))
const NodeRegistries = lazyWithChunkRecovery(() => import('@/pages/node-registries'))
const XrayPresets = lazyWithChunkRecovery(() => import('@/pages/node-presets'))
const NodeWireGuard = lazyWithChunkRecovery(() => import('@/pages/node-wireguard'))
const Settings = lazyWithChunkRecovery(() => import('@/pages/settings'))
const CleanupSettings = lazyWithChunkRecovery(() => import('@/pages/settings-cleanup'))
const GeneralSettings = lazyWithChunkRecovery(() => import('@/pages/settings-general'))
const TrafficAccounting = lazyWithChunkRecovery(() => import('@/pages/settings-traffic-accounting'))
const HwidSettings = lazyWithChunkRecovery(() => import('@/pages/settings-hwid'))
const SubscriptionSettings = lazyWithChunkRecovery(() => import('@/pages/subscription-settings'))
const SubscriptionFirewallPage = lazyWithChunkRecovery(() => import('@/pages/subscription-firewall'))
const SubscriptionResponsePolicies = lazyWithChunkRecovery(() => import('@/pages/subscription-response-policies'))
const WebhookSettings = lazyWithChunkRecovery(() => import('@/pages/settings-webhook'))
const Statistics = lazyWithChunkRecovery(() => import('@/pages/statistics'))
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

function TemplatesIndex() {
  const { admin } = useAdmin()
  const defaultPath = hasPermission(admin, 'templates', 'read') ? '/templates/subscriptions' : hasPermission(admin, 'client_templates', 'read') ? '/templates/client' : '/settings/theme'

  return <Navigate to={defaultPath} replace />
}

const fetchAdminLoader = async (): Promise<any> => {
  try {
    const response = await getCurrentAdmin()
    return response
  } catch (error) {
    if (isAuthenticationError(error)) {
      throw Response.redirect('/login')
    }

    throw error
  }
}

function OldFirewallLocationRedirect() {
  const location = useLocation()
  // Existing bookmarks keep their tab/scenario selection after the UI rename.
  return <Navigate to={{ pathname: '/subscriptions/devices', search: location.search }} replace />
}

function withRouteSuspense(element: ReactElement, fallback = <LoadingSpinner />) {
  return <Suspense fallback={fallback}>{element}</Suspense>
}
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
        path: '/subscriptions/response-policies',
        element: withRouteSuspense(<SubscriptionResponsePolicies />),
      },
      {
        path: '/subscriptions/devices',
        element: withRouteSuspense(<SubscriptionFirewallPage />),
      },
      {
        path: '/subscription-firewall',
        element: <OldFirewallLocationRedirect />,
      },
      {
        path: '/statistics',
        element: withRouteSuspense(<Statistics />),
      },
      {
        path: '/hosts',
        element: withRouteSuspense(<Hosts />),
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
            path: '/nodes/cores',
            element: withRouteSuspense(<CoresLayout />),
            children: [
              {
                index: true,
                element: withRouteSuspense(<CoresIndex />),
              },
              {
                path: ':coreId',
                element: withRouteSuspense(<CoresCoreEditorRoute />),
              },
            ],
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
            element: withRouteSuspense(<NodeWireGuard />),
          },
          {
            path: '/nodes/registry/:nodeUuid',
            element: withRouteSuspense(<NodeDetailPage />),
          },
        ],
      },
      {
        path: '/groups',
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
            path: '/settings/subscriptions',
            element: withRouteSuspense(<SubscriptionSettings />),
          },
          {
            path: '/settings/hwid',
            element: withRouteSuspense(<HwidSettings />),
          },
          {
            path: '/settings/webhook',
            element: withRouteSuspense(<WebhookSettings />),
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
