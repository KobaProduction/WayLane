import type { SettingsContextValue } from '@/entities/settings'
import {
  getGetGeneralSettingsQueryKey, getGetSettingsQueryKey, useGetSettings,
} from '@/shared/api/generated'
import { validationDescription } from '@/shared/lib/validation-description'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { writeSettings, type SettingsReceipt } from '../api/settings-receipt'
import { settingsMutation, type SettingsSection } from './settings-mutation'

function maintainSettingsCache(queryClient: ReturnType<typeof useQueryClient>, receipt: SettingsReceipt, section: SettingsSection) {
  const fullKey = getGetSettingsQueryKey()
  const generalKey = getGetGeneralSettingsQueryKey()
  if (section === 'general') {
    if (receipt.saved.general) queryClient.setQueryData(generalKey, receipt.saved.general)
    void queryClient.invalidateQueries({ queryKey: generalKey, exact: true })
    void queryClient.invalidateQueries({ queryKey: fullKey, exact: true, refetchType: 'none' })
  } else {
    queryClient.setQueryData(fullKey, receipt.saved)
    void queryClient.invalidateQueries({ queryKey: fullKey, exact: true })
  }
}

function useSettingsMutation(section: SettingsSection, canSave: boolean) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { mutateAsync, isPending } = useMutation({
    mutationFn: writeSettings,
    retry: false,
    onSuccess: receipt => {
      if (receipt.refreshUnconfirmed) toast.warning(t('settings.refreshUnconfirmed'))
      else toast.success(t(`settings.${section}.saveSuccess`))
      maintainSettingsCache(queryClient, receipt, section)
    },
    onError: error => {
      const title = t(`settings.${section}.saveFailed`)
      toast.error(title, { description: validationDescription(error) ?? title })
    },
  })
  return useSettingsCommit(section, canSave, mutateAsync, isPending)
}

function useSettingsCommit(
  section: SettingsSection, canSave: boolean,
  mutateAsync: (input: NonNullable<ReturnType<typeof settingsMutation>>) => Promise<SettingsReceipt>, isPending: boolean,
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
  const { data: settings, isLoading, error } = useGetSettings({ query: { enabled: canReadSettings && section !== 'general' } })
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
