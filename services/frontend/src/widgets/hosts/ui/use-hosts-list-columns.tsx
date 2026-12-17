import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { ListColumn } from '@/shared/ui/list-generator'
import type { BaseHost } from '@/shared/api/generated'
import { cn } from '@/shared/lib/utils'
import { HostActionsMenu } from '@/features/manage-host'
import { HostAddressValue } from './host-address-value'

interface UseHostsListColumnsProps {
  onEdit: (host: BaseHost) => void
  onDuplicate: (host: BaseHost) => Promise<void>
  onDataChanged: () => void
  canUpdate?: boolean
  canCreate?: boolean
}

type Translate = ReturnType<typeof useTranslation>['t']

function HostNameCell({ host }: { host: BaseHost }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className={cn('h-2 w-2 shrink-0 rounded-full', host.is_disabled ? 'bg-red-500' : 'bg-green-500')} />
      <span className="truncate font-medium">{host.remark ?? ''}</span>
    </div>
  )
}

function HostAddressCell({ host }: { host: BaseHost }) {
  return (
    <span dir="ltr" className="text-muted-foreground truncate font-mono text-xs">
      <HostAddressValue host={host} />
    </span>
  )
}

function hostColumns(t: Translate, actions: UseHostsListColumnsProps): ListColumn<BaseHost>[] {
  const columns: ListColumn<BaseHost>[] = [
    { id: 'remark', header: t('name'), width: '3fr', cell: host => <HostNameCell host={host} /> },
    { id: 'address', header: t('address'), width: '1fr', cell: host => <HostAddressCell host={host} />, hideOnMobile: true },
    { id: 'inbound', header: t('inbound'), width: '1fr', cell: host => <span className="text-muted-foreground truncate text-xs">{host.inbound_tag ?? ''}</span>, hideOnMobile: true },
  ]
  if (actions.canUpdate || actions.canCreate) {
    columns.push({
      id: 'actions',
      header: '',
      width: '64px',
      align: 'end',
      hideOnMobile: true,
      cell: host => <HostActionsMenu host={host} {...actions} />,
    })
  }
  return columns
}

export const useHostsListColumns = ({ onEdit, onDuplicate, onDataChanged, canUpdate = true, canCreate = true }: UseHostsListColumnsProps) => {
  const { t } = useTranslation()

  return useMemo(
    () => hostColumns(t, { onEdit, onDuplicate, onDataChanged, canUpdate, canCreate }),
    [t, onEdit, onDuplicate, onDataChanged, canUpdate, canCreate],
  )
}
