import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useGetInboundDetails, type BaseHost } from '@/shared/api/generated'
import { Checkbox } from '@/shared/ui/checkbox'
import { Input } from '@/shared/ui/input'
import { cn } from '@/shared/lib/utils'
import { selectMember } from '../model/balancer-draft'

type MembersProps = { hosts: BaseHost[]; ids: number[]; change: (ids: number[]) => void }

export function BalancerMembers({ hosts, ids, change }: MembersProps) {
  const { t } = useTranslation()
  const [search, setSearch] = useState('')
  const { data } = useGetInboundDetails()
  const tags = data && new Set(data.map(item => item.tag))
  const query = search.trim().toLowerCase()
  const matches = hosts.filter(host => [host.remark, host.inbound_tag, ...(host.address ?? [])]
    .some(value => value?.toLowerCase().includes(query)))
  return <fieldset className="min-w-0 space-y-2">
    <legend className="flex w-full items-center justify-between text-sm font-medium">
      {t('hostBalancer.members')}<span className="text-muted-foreground tabular-nums">{ids.length} / 32</span>
    </legend>
    {hosts.length > 5 && <Input type="search" value={search} aria-label={t('hostBalancer.search')}
      placeholder={t('hostBalancer.search')} onChange={event => setSearch(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter') event.preventDefault() }} />}
    <div className="max-h-60 divide-y overflow-y-auto rounded-md border">
      {matches.map(host => {
        const id = host.id
        if (id == null) return null
        const selected = ids.includes(id)
        const unavailable = tags && (!host.inbound_tag || !tags.has(host.inbound_tag))
        const status = unavailable ? 'vpnLibrary.inboundUnavailable' : host.is_disabled ? 'disabled' : null
        return <label key={id} className={cn('flex cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-muted/50', selected && 'bg-muted/40')}>
          <Checkbox checked={selected} disabled={!selected && ids.length >= 32}
            onCheckedChange={value => change(selectMember(ids, id, value === true))} />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">{host.remark || '#' + id}</span>
            <span className="text-muted-foreground block truncate text-xs">
              {[host.inbound_tag, host.address?.join(', '), host.balancer_only && t('hostBalancer.only')].filter(Boolean).join(' · ')}
            </span>
          </span>
          {status && <span className="text-muted-foreground max-w-[40%] text-end text-xs">{t(status)}</span>}
        </label>
      })}
      {!matches.length && <p className="text-muted-foreground p-4 text-sm">{t(hosts.length ? 'hostBalancer.noMatches' : 'hostBalancer.needHosts')}</p>}
    </div>
    {hosts.length === 1 && <p className="text-muted-foreground text-xs">{t('hostBalancer.needHosts')}</p>}
  </fieldset>
}
