import { ClientTemplateType, getGetHostsQueryKey, getHosts, useGetClientTemplatesSimple, type BaseHost } from '@/shared/api/generated'
import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

export function useHostTransportTargets(isDialogOpen: boolean, isTransportOpen: boolean) {
  const { data: hosts = [], isLoading: isLoadingHosts } = useQuery({
    queryKey: getGetHostsQueryKey(),
    queryFn: () => getHosts(),
    enabled: isDialogOpen && isTransportOpen,
    select: (data: BaseHost[]) => data.filter((host: BaseHost) => host.id != null),
  })
  return { hosts, isLoadingHosts }
}

export function useXrayHostTemplates(isDialogOpen: boolean) {
  const { t } = useTranslation()
  const { data: xrayTemplateData, isLoading: isLoadingXrayTemplates } = useGetClientTemplatesSimple(
    { template_type: ClientTemplateType.xray_subscription, all: true },
    { query: { enabled: isDialogOpen } },
  )
  const xrayTemplates = useMemo(() => (xrayTemplateData?.templates ?? []).filter(template => !template.is_default), [xrayTemplateData?.templates])
  const isXrayTemplateSelectDisabled = isLoadingXrayTemplates
  const xrayTemplatePlaceholder = isLoadingXrayTemplates ? t('loading', { defaultValue: 'Loading...' }) : t('hostsDialog.selectXrayTemplate')
  return { xrayTemplates, isXrayTemplateSelectDisabled, xrayTemplatePlaceholder, isLoadingXrayTemplates }
}

export type XrayHostTemplates = ReturnType<typeof useXrayHostTemplates>
