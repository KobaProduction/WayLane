import PageHeader from '@/components/layout/page-header'
import { useAdmin } from '@/hooks/use-admin'
import { cn } from '@/lib/utils'
import { getGetGeneralSettingsQueryKey, getGetSettingsQueryKey, useGetSettings, useModifySettings } from '@/service/api'
import { accessQueryKey, getSubscriptionAccess, saveSubscriptionAccess } from '@/features/subscriptions/subscription-access-contract'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Activity, Database, LucideIcon, Palette, Settings as SettingsIcon } from 'lucide-react'
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Outlet, useLocation, useNavigate } from 'react-router'
import { toast } from 'sonner'
import { hasPermission } from '@/utils/rbac'

interface Tab {
  id: string
  label: string
  icon: LucideIcon
  url: string
}

// Create context for settings
interface SettingsContextType {
  settings: any
  isLoading: boolean
  error: any
  updateSettings: (data: any) => Promise<void>
  isSaving: boolean
}

const SettingsContext = createContext<SettingsContextType | undefined>(undefined)

export const useSettingsContext = () => {
  const context = useContext(SettingsContext)
  if (!context) {
    throw new Error('useSettingsContext must be used within SettingsProvider')
  }
  return context!
}

const allTabs: Tab[] = [
  { id: 'general', label: 'settings.general.title', icon: SettingsIcon, url: '/settings/general' },
  { id: 'trafficAccounting', label: 'settings.trafficAccounting.title', icon: Activity, url: '/settings/traffic-accounting' },
  { id: 'cleanup', label: 'settings.cleanup.title', icon: Database, url: '/settings/cleanup' },
  { id: 'theme', label: 'theme.title', icon: Palette, url: '/settings/theme' },
]

export function SettingsProvider({ activeTab, children }: { activeTab: string; children: ReactNode }) {
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const canUpdateSettings = hasPermission(admin, 'settings', 'update')
  const canReadSettings = hasPermission(admin, 'settings', 'read') && canUpdateSettings
  const canReadGeneral = hasPermission(admin, 'settings', 'read_general') && canUpdateSettings

  const queryClient = useQueryClient()
  const [savingAccess, setSavingAccess] = useState(false)
  const {
    data: accessSnapshot,
    isLoading: loadingAccess,
    error: accessError,
  } = useQuery({
    queryKey: accessQueryKey,
    queryFn: getSubscriptionAccess,
    enabled: canReadSettings && activeTab === 'subscriptions',
  })

  // Only fetch settings for sudo admins (non-sudo admins only need theme settings which are client-side)
  const {
    data: nativeSettings,
    isLoading: loadingNative,
    error: nativeError,
  } = useGetSettings({
    query: {
      enabled: canReadSettings && activeTab !== 'subscriptions',
    },
  })
  const settings = useMemo(
    () => activeTab === 'subscriptions'
      ? accessSnapshot ? { subscription: accessSnapshot.config } : undefined
      : nativeSettings,
    [activeTab, accessSnapshot, nativeSettings],
  )
  const isLoading = activeTab === 'subscriptions' ? loadingAccess : loadingNative
  const error = activeTab === 'subscriptions' ? accessError : nativeError
  const isSaving = activeTab === 'subscriptions' ? savingAccess : false

  const { mutateAsync: modifySettingsAsync, isPending: savingNative } = useModifySettings({
    mutation: {
      onSuccess: updatedSettings => {
        toast.success(t(`settings.${activeTab}.saveSuccess`))
        queryClient.setQueryData(getGetSettingsQueryKey(), updatedSettings)
        if (updatedSettings?.general) {
          queryClient.setQueryData(getGetGeneralSettingsQueryKey(), updatedSettings.general)
        }
        // Invalidate settings query to refresh with new data from API response
        queryClient.invalidateQueries({ queryKey: ['/api/settings'] })
        queryClient.invalidateQueries({ queryKey: ['/api/settings/general'] })
      },
      onError: (error: any) => {
        // Extract validation errors from FetchError
        let errorMessage = t(`settings.${activeTab}.saveFailed`)

        // Helper function to extract nested error messages
        const extractErrorMessages = (obj: any, prefix = ''): string[] => {
          const messages: string[] = []

          if (typeof obj === 'string') {
            messages.push(prefix ? `${prefix}: ${obj}` : obj)
          } else if (Array.isArray(obj)) {
            obj.forEach((item, index) => {
              messages.push(...extractErrorMessages(item, `${prefix}[${index}]`))
            })
          } else if (obj && typeof obj === 'object') {
            Object.entries(obj).forEach(([key, value]) => {
              const newPrefix = prefix ? `${prefix}.${key}` : key
              messages.push(...extractErrorMessages(value, newPrefix))
            })
          }

          return messages
        }

        // For FetchError from ofetch/nuxt
        if (error?.data?.detail) {
          const detail = error.data.detail
          const extractedMessages = extractErrorMessages(detail)
          if (extractedMessages.length > 0) {
            errorMessage = extractedMessages.join(', ')
          }
        }
        // Fallback for other error structures
        else if (error?.response?.data?.detail) {
          const detail = error.response.data.detail
          const extractedMessages = extractErrorMessages(detail)
          if (extractedMessages.length > 0) {
            errorMessage = extractedMessages.join(', ')
          }
        }
        // Fallback to error message
        else if (error?.message) {
          errorMessage = error.message
        }

        toast.error(t(`settings.${activeTab}.saveFailed`), {
          description: errorMessage,
        })
      },
    },
  })

  // Wrapper function to filter data based on active tab (only for sudo admins)
  const handleUpdateSettings = useCallback(
    async (data: any) => {
      if (!canReadSettings && !canReadGeneral) return

      if (activeTab === 'subscriptions') {
        const subscription = data.subscription ?? data.data?.subscription
        if (!accessSnapshot || !subscription) return
        setSavingAccess(true)
        try {
          const saved = await saveSubscriptionAccess({
            ...accessSnapshot,
            config: {
              ...accessSnapshot.config, ...subscription,
              response_policy: accessSnapshot.config.response_policy,
              device_events: accessSnapshot.config.device_events,
            },
          })
          queryClient.setQueryData(accessQueryKey, saved)
          queryClient.invalidateQueries({ queryKey: getGetSettingsQueryKey() })
          toast.success(t('settings.subscriptions.saveSuccess'))
        } catch (reason) {
          const error = reason as { status?: number; data?: { detail?: string } }
          toast.error(error.status === 409
            ? t('subscriptionResponsePolicy.ui.errorConflict')
            : error.data?.detail ?? t('settings.subscriptions.saveFailed'))
          throw reason
        } finally {
          setSavingAccess(false)
        }
        return
      }

      let filteredData: any = {}

      // Only include data relevant to the active tab
      switch (activeTab) {
        case 'hwid':
          filteredData = data.hwid ? { data: { hwid: data.hwid } } : data
          break
        case 'webhook':
          // Add webhook specific filtering if needed
          filteredData = { data: data }
          break
        case 'cleanup':
          // Add cleanup specific filtering if needed
          filteredData = { data: data }
          break
        case 'theme':
          // Theme settings are client-side only, no API call needed
          return
        default:
          filteredData = { data: data }
      }

      await modifySettingsAsync(filteredData)
    },
    [canReadSettings, canReadGeneral, activeTab, accessSnapshot, queryClient, t, modifySettingsAsync],
  )

  // Memoize context value to ensure stability during HMR
  const settingsContextValue: SettingsContextType = useMemo(
    () => ({
      settings: canReadSettings ? settings || {} : {},
      isLoading: canReadSettings ? isLoading : false,
      error: canReadSettings ? error : null,
      updateSettings: canReadSettings || canReadGeneral ? handleUpdateSettings : async () => {},
      isSaving: canReadSettings || canReadGeneral ? isSaving || savingNative : false,
    }),
    [canReadSettings, canReadGeneral, settings, isLoading, error, isSaving, savingNative, handleUpdateSettings],
  )

  return <SettingsContext.Provider value={settingsContextValue}>{children}</SettingsContext.Provider>
}

export default function Settings() {
  const { t } = useTranslation()
  const location = useLocation()
  const navigate = useNavigate()
  const { admin } = useAdmin()
  const canUpdateSettings = hasPermission(admin, 'settings', 'update')
  const canReadSettings = hasPermission(admin, 'settings', 'read') && canUpdateSettings
  const canReadGeneral = hasPermission(admin, 'settings', 'read_general') && canUpdateSettings
  const tabs = allTabs.filter(tab => {
    if (tab.id === 'theme') return true
    if (tab.id === 'general') return canReadGeneral
    return canReadSettings
  })
  const currentTab = tabs.find(tab => location.pathname === tab.url)
  const activeTab = currentTab?.id || (canReadGeneral ? 'general' : 'theme')

  return (
    <SettingsProvider activeTab={activeTab}>
      <div className="flex w-full flex-col items-start gap-0">
        <PageHeader title={t(`settings.${activeTab}.title`)} description="manageSettings" />

        <div className="relative w-full">
          <div className="flex">
            <div className="w-full">
              <div className="scrollbar-hide flex overflow-x-auto border-b px-4 lg:flex-wrap">
                {tabs.map(tab => {
                  const isActive = activeTab === tab.id
                  return (
                    <button
                      key={tab.id}
                      onClick={() => navigate(tab.url)}
                      className={cn(
                        'relative flex-shrink-0 px-3 py-2 text-sm font-medium whitespace-nowrap transition-colors',
                        isActive ? 'border-primary text-foreground border-b-2' : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      <div className="flex items-center gap-1.5">
                        <tab.icon className="h-4 w-4" />
                        <span>{t(tab.label)}</span>
                      </div>
                    </button>
                  )
                })}
              </div>
              <div>
                <Outlet />
              </div>
            </div>
          </div>
        </div>
      </div>
    </SettingsProvider>
  )
}
