import { invalidateConfigurations } from '@/entities/core-config'
import { useState } from 'react'
import { useForm, type Resolver } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import type { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { HostFormSchema, hostFormDefaultValues, hostToForm, type HostFormValues } from '@/entities/host'
import { type BaseHost, type CreateHost, createHost, useGetInboundDetails } from '@/shared/api/generated'
import { queryClient } from '@/shared/lib/query-client'

type Translate = ReturnType<typeof useTranslation>['t']

export function refreshHostsData() {
  return invalidateConfigurations(queryClient, 'visibility')
}

export function useHostsRefresh(onRefresh?: () => Promise<unknown>, isRefreshingProp?: boolean) {
  const [isManualRefreshing, setIsManualRefreshing] = useState(false)
  const handleRefreshClick = async () => {
    if (onRefresh) {
      await onRefresh()
      return
    }
    setIsManualRefreshing(true)
    try {
      await refreshHostsData()
    } finally {
      setIsManualRefreshing(false)
    }
  }
  return { handleRefreshClick, isRefreshing: isRefreshingProp ?? isManualRefreshing }
}

function duplicateHostConnection(host: BaseHost) {
  return {
    remark: `${host.remark || ''} (copy)`,
    address: host.address || [],
    port: host.port,
    inbound_tag: host.inbound_tag || '',
    status: host.status || [],
    host: host.host || [],
    sni: host.sni || [],
    path: host.path || '',
    security: host.security || 'inbound_default',
    alpn: !host.alpn || host.alpn.length === 0 ? undefined : host.alpn,
    fingerprint: host.fingerprint === '' ? undefined : host.fingerprint,
  } as const
}

function duplicateHostFlags(host: BaseHost, priority: number) {
  return {
    allowinsecure: host.allowinsecure || false,
    is_disabled: host.is_disabled || false,
    balancer_only: !!host.balancer_only,
    random_user_agent: host.random_user_agent || false,
    use_sni_as_host: host.use_sni_as_host || false,
    vless_route: host.vless_route || undefined,
    priority,
    ech: host.ech,
    pinned_peer_cert_sha256: host.pinned_peer_cert_sha256 || undefined,
    verify_peer_cert_by_name: host.verify_peer_cert_by_name || undefined,
  }
}

function duplicateHostTransport(host: BaseHost) {
  return {
    fragment_settings: host.fragment_settings,
    noise_settings: host.noise_settings,
    mux_settings: host.mux_settings,
    transport_settings: host.transport_settings as any, // Generated output/input types differ.
    http_headers: host.http_headers || {},
    wireguard_overrides: host.wireguard_overrides ?? undefined,
    final_mask_settings: host.final_mask_settings ?? undefined,
    cipher_suites: host.cipher_suites ?? undefined,
  }
}

export function duplicateHostPayload(host: BaseHost, hosts: BaseHost[] | undefined): CreateHost {
  const maxPriority = hosts?.length ? Math.max(...hosts.map(item => item.priority ?? 0)) : 0
  return { ...duplicateHostConnection(host), ...duplicateHostFlags(host, maxPriority + 1), ...duplicateHostTransport(host) }
}

async function duplicateHost(host: BaseHost, hosts: BaseHost[] | undefined, t: Translate) {
  try {
    await createHost(duplicateHostPayload(host, hosts))
    toast.success(t('host.duplicateSuccess', { name: host.remark || '' }))
    refreshHostsData()
  } catch {
    toast.error(t('host.duplicateFailed', { name: host.remark || '' }))
  }
}

type HostEditorInputs = {
  onAddHost: (open: boolean) => void
  onSubmit: (data: HostFormValues) => Promise<{ status: number }>
  editingHost: BaseHost | null
  setEditingHost: (host: BaseHost | null) => void
  canCreate: boolean
  canUpdate: boolean
  hosts?: BaseHost[]
  t: Translate
}

function useHostEditorForm() {
  return useForm<HostFormValues>({
    resolver: zodResolver(HostFormSchema) as Resolver<HostFormValues>,
    defaultValues: hostFormDefaultValues,
  })
}

type HostEditorForm = ReturnType<typeof useHostEditorForm>

function editHost(host: BaseHost, form: HostEditorForm, { canUpdate, setEditingHost, onAddHost }: HostEditorInputs) {
  if (!canUpdate) return

  // Host mapping preserves an existing MASQUE settings block and its possibly empty DNS list.
  form.reset(hostToForm(host))
  setEditingHost(host)
  onAddHost(true)
}

function openHostEditor(open: boolean, form: HostEditorForm, inputs: HostEditorInputs) {
  const { editingHost, canUpdate, canCreate, setEditingHost, onAddHost } = inputs
  if (open && editingHost && !canUpdate) return
  if (open && !editingHost && !canCreate) return
  if (!open) {
    setEditingHost(null)
    form.reset(hostFormDefaultValues)
  } else if (!editingHost) {
    form.reset(hostFormDefaultValues)
  }
  onAddHost(open)
}

async function submitHostEditor(data: HostFormValues, inputs: HostEditorInputs): Promise<{ status: number }> {
  const { editingHost, canUpdate, canCreate, onSubmit, t } = inputs
  try {
    if (editingHost?.id ? !canUpdate : !canCreate) return { status: 403 }

    const response = await onSubmit(data)
    if (response.status === 200) {
      const successKey = editingHost?.id ? 'hostsDialog.editSuccess' : 'hostsDialog.createSuccess'
      toast.success(t(successKey, { name: data.remark }))
      refreshHostsData()
    }
    return response
  } catch (error) {
    console.error('Error submitting form:', error)
    throw error
  }
}

export function useHostListEditor(inputs: HostEditorInputs) {
  const form = useHostEditorForm()
  const { data: inbounds = [], isLoading: isLoadingInbounds, isSuccess } = useGetInboundDetails({ query: { refetchOnMount: 'always' } })
  const handleEdit = (host: BaseHost) => editHost(host, form, inputs)
  const handleDuplicate = async (host: BaseHost) => {
    if (!inputs.canCreate || !host) return
    await duplicateHost(host, inputs.hosts, inputs.t)
  }
  const handleSubmit = (data: HostFormValues) => submitHostEditor(data, inputs)
  const handleOpenChange = (open: boolean) => openHostEditor(open, form, inputs)

  return { form, inbounds, isLoadingInbounds, hasInboundData: isSuccess, handleEdit, handleDuplicate, handleSubmit, handleOpenChange }
}
