import type { SettingsContextValue } from '@/entities/settings'
import {
  getGetGeneralSettingsQueryKey, getGetSettingsQueryKey, useGetSettings, useModifySettings,
} from '@/shared/api/generated'
import { validationDescription } from '@/shared/lib/validation-description'
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { settingsMutation, type SettingsSection } from './settings-mutation'

function maintainSettingsCache(queryClient: ReturnType<typeof useQueryClient>, updated: Awaited<ReturnType<ReturnType<typeof useModifySettings>['mutateAsync']>>) {
  const fullKey = getGetSettingsQueryKey()
  const generalKey = getGetGeneralSettingsQueryKey()
  queryClient.setQueryData(fullKey, updated)
  if (updated?.general) queryClient.setQueryData(generalKey, updated.general)
  void queryClient.invalidateQueries({ queryKey: fullKey })
  void queryClient.invalidateQueries({ queryKey: generalKey })
}

function useSettingsMutation(section: SettingsSection, canSave: boolean) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { mutateAsync, isPending } = useModifySettings({
    mutation: {
      onSuccess: updated => {
        toast.success(t(`settings.${section}.saveSuccess`))
        maintainSettingsCache(queryClient, updated)
      },
      onError: error => {
        const title = t(`settings.${section}.saveFailed`)
        toast.error(title, { description: validationDescription(error) ?? title })
      },
    },
  })
  return useSettingsCommit(section, canSave, mutateAsync, isPending)
}

function useSettingsCommit(
  section: SettingsSection, canSave: boolean,
  mutateAsync: ReturnType<typeof useModifySettings>['mutateAsync'], isPending: boolean,
) {
  const updateSettings = useCallback(async (value: unknown) => {
    if (!canSave) return
    const input = settingsMutation(section, value)
    if (input) await mutateAsync(input)
  }, [canSave, section, mutateAsync])
  return { updateSettings, isSaving: canSave && isPending }
}

export function useSettingsSession(
  section: SettingsSection, canReadSettings: boolean, canReadGeneral: boolean,
): SettingsContextValue {
  const { data: settings, isLoading, error } = useGetSettings({ query: { enabled: canReadSettings } })
  const canSave = section === 'general' ? canReadGeneral : canReadSettings
  const { updateSettings, isSaving } = useSettingsMutation(section, canSave)

  return useMemo(() => ({
    settings: canReadSettings ? settings ?? {} : {},
    isLoading: canReadSettings && isLoading,
    error: canReadSettings ? error : null,
    updateSettings,
    isSaving,
  }), [canReadSettings, settings, isLoading, error, isSaving, updateSettings])
}
