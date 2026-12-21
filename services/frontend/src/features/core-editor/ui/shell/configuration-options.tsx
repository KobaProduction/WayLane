import { createContext, useContext, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { hasPermission, useAdmin } from '@/entities/administrator'
import { Switch } from '@/shared/ui/switch'
import { Button } from '@/shared/ui/button'
import type { CoreDocumentIdentity } from '../../model/core-document-identity'
import { useConfigurationVisibility } from '../../model/use-configuration-visibility'
import { ArchivedDocument } from './archived-document'

type Visibility = { enabled: boolean; pending: boolean; change: (enabled: boolean) => void }
const VisibilityContext = createContext<Visibility | null>(null)

export function useHostVisibility() {
  return useContext(VisibilityContext)
}

export function HostVisibilityCheckbox() {
  const { t } = useTranslation()
  const visibility = useHostVisibility()
  if (!visibility) return null
  return <label className="my-4 flex cursor-pointer items-start justify-between gap-4 rounded-md border p-4">
    <span className="grid gap-1">
      <span className="text-sm font-medium">{t('vpnLibrary.showInHosts')}</span>
      <span className="text-muted-foreground max-w-2xl text-sm">{t('vpnLibrary.showInHostsHint')}</span>
    </span>
    <Switch aria-label={t('vpnLibrary.showInHosts')} checked={visibility.enabled} disabled={visibility.pending}
      onCheckedChange={visibility.change} />
  </label>
}

export function ConfigurationOptions({ document, children }: { document: CoreDocumentIdentity; children: ReactNode }) {
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const { options, toggle } = useConfigurationVisibility(document)
  const state = options.data
  if (!state && options.isError) return <Button className="m-4 self-start" variant="outline" onClick={() => void options.refetch()}>{t('retry')}</Button>
  if (!state) return <p className="p-4 text-sm text-muted-foreground">{t('loading')}</p>
  if (state.archived) return <ArchivedDocument document={document} name={state.name} />
  const value = hasPermission(admin, 'cores', 'update')
    ? { enabled: state.show_in_hosts, pending: toggle.isPending, change: toggle.mutate } : null
  return <VisibilityContext.Provider value={value}>{children}</VisibilityContext.Provider>
}
