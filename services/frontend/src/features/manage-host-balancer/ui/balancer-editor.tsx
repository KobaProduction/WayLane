import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BalancerStrategy, type BalancerDetails, type BalancerInput, type BaseHost } from '@/shared/api/generated'
import { HostEditorDialog } from '@/entities/host'
import { Input } from '@/shared/ui/input'
import { Label } from '@/shared/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Switch } from '@/shared/ui/switch'
import { balancerDraft, balancerPayload, probesHosts, type BalancerDraft } from '../model/balancer-draft'
import { BalancerMembers } from './balancer-members'

type EditorProps = {
  hosts: BaseHost[]
  item: BalancerDetails | null
  saving: boolean
  close: () => void
  save: (body: BalancerInput) => void
}

function StrategyFields({ draft, change }: { draft: BalancerDraft; change: (patch: Partial<BalancerDraft>) => void }) {
  const { t } = useTranslation()
  const hint = draft.strategy === 'leastPing' ? 'pingHint' : draft.strategy === 'leastLoad' ? 'loadHint' : 'simpleHint'
  return <div className="space-y-2">
    <div className="grid gap-3 sm:grid-cols-2">
      <Label className="grid gap-2">{t('hostBalancer.name')}
        <Input required maxLength={120} value={draft.name} onChange={event => change({ name: event.target.value })} />
      </Label>
      <div className="grid gap-2">
        <Label htmlFor="balancer-strategy">{t('hostBalancer.strategy')}</Label>
        <Select value={draft.strategy} onValueChange={value => change({ strategy: value as BalancerStrategy })}>
          <SelectTrigger id="balancer-strategy"><SelectValue /></SelectTrigger>
          <SelectContent>{Object.values(BalancerStrategy).map(value =>
            <SelectItem key={value} value={value}>{t('hostBalancer.' + value)}</SelectItem>)}</SelectContent>
        </Select>
      </div>
    </div>
    <p className="text-muted-foreground text-xs">{t('hostBalancer.' + hint)}</p>
    {probesHosts(draft.strategy) && <Label className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
      <span className="whitespace-normal">{t('hostBalancer.interval')}</span>
      <Input type="number" className="w-24" min={30} max={3600} required value={draft.probe_interval || ''}
        onChange={event => change({ probe_interval: Number(event.target.value) })} />
    </Label>}
  </div>
}

export function BalancerEditor({ hosts, item, saving, close, save }: EditorProps) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState(() => balancerDraft(item ?? undefined))
  const change = (patch: Partial<BalancerDraft>) => setDraft(value => ({ ...value, ...patch }))
  const body = balancerPayload(draft)
  return <HostEditorDialog kind="balancer" editing={!!item} open onClose={close} saving={saving} valid={!!body}
    onSubmit={event => {
      event.preventDefault()
      if (body && !saving) save(body)
    }}>
    <fieldset disabled={saving} className="min-w-0 space-y-5">
      <StrategyFields draft={draft} change={change} />
      <BalancerMembers hosts={hosts} ids={draft.host_ids} change={host_ids => change({ host_ids })} />
      <div className="space-y-3 border-t pt-4">
        <Label className="flex items-center justify-between gap-3"><span className="whitespace-normal">{t('hostBalancer.hide')}</span>
          <Switch checked={draft.hide_members} onCheckedChange={hide_members => change({ hide_members })} />
        </Label>
        <Label className="flex items-center justify-between gap-3"><span className="whitespace-normal">{t('hostBalancer.disable')}</span>
          <Switch checked={draft.is_disabled} onCheckedChange={is_disabled => change({ is_disabled })} />
        </Label>
      </div>
    </fieldset>
  </HostEditorDialog>
}
