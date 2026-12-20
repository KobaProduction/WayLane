import { createContext, useContext, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { hasPermission, useAdmin } from '@/entities/administrator'
import { Checkbox } from '@/shared/ui/checkbox'
import { Button } from '@/shared/ui/button'
import type { CoreDocumentIdentity } from '../../model/core-document-identity'
import { useConfigurationVisibility } from '../../model/use-configuration-visibility'
import { ArchivedDocument } from './archived-document'

type Visibility = { enabled: boolean; pending: boolean; change: (enabled: boolean) => void }
const VisibilityContext = createContext<Visibility | null>(null)

export function HostVisibilityCheckbox() {
  const { t } = useTranslation()
  const visibility = useContext(VisibilityContext)
  if (!visibility) return null
  return <label className="flex cursor-pointer items-center gap-2 text-sm">
    <Checkbox checked={visibility.enabled} disabled={visibility.pending}
      onCheckedChange={value => visibility.change(value === true)} />
    {t('vpnLibrary.showInHosts')}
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
