import { createContext, useContext } from 'react'
import { useTranslation } from 'react-i18next'
import type { BaseHost } from '@/shared/api/generated'
import { cn } from '@/shared/lib/utils'

export const AvailableInbounds = createContext<ReadonlySet<string> | null>(null)

export function HostAvailability({ host }: { host: BaseHost }) {
  const { t } = useTranslation()
  const tags = useContext(AvailableInbounds)
  const unavailable = tags && (!host.inbound_tag || !tags.has(host.inbound_tag))
  const color = unavailable ? 'bg-amber-500' : host.is_disabled ? 'bg-red-500' : 'bg-green-500'
  return <>
    <span className={cn('size-2 shrink-0 rounded-full', color)} />
    <div className="min-w-0">
      <div className="truncate font-medium">{host.remark}</div>
      {host.balancer_only && <div className="text-muted-foreground text-xs">{t('hostBalancer.only')}</div>}
      {unavailable && <div className="text-xs text-amber-600 dark:text-amber-400">{t('vpnLibrary.inboundUnavailable')}</div>}
    </div>
  </>
}
