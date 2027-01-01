import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import type { BlazeInboundChange } from '../../lib/blaze-document-draft'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { CoreEditorSelect } from '../shared/core-editor-select'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'

import type { ProxyEntry } from '../../model/blaze/runtime-snapshots'

import type { ProxyPresetPath } from '../../model/blaze/blaze-route-query'
import { ProxyAccounts } from '../shared/proxy-accounts'
import { accountEdits, generateMixedAccountCredentials, type ProxyAccount } from '../../lib/proxy-accounts'

type Draft = { name: string; kind: ProxyEntry['kind']; port: string; accounts: ProxyAccount[] }

function initialProxyDraft(item: ProxyEntry | 'new'): Draft {
  const count = item === 'new' ? 0 : item.account_count ?? Number(item.has_credentials)
  const accounts = count ? Array.from({ length: count }, (_, source) => ({
    source, user: '', pass: '',
  })) : [{ user: '', pass: '' }]
  return item === 'new'
    ? { name: '', kind: 'mixed', port: '', accounts }
    : { name: item.name, kind: item.kind, port: item.address.split(':').slice(-1)[0] ?? '', accounts }
}

/** Auth fields are write-only. The enclosing shared editor owns loading, table and revision. */
export function BlazeCoreLocalProxyDialog({ item, onClose, onStage, onDirtyChange, onBindPreset }: {
  item: ProxyEntry | 'new'
  onBindPreset: (name: string, field: ProxyPresetPath) => void
  onClose: () => void
  onStage: (change: BlazeInboundChange) => Promise<boolean>
  onDirtyChange: (dirty: boolean) => void
}) {
  const { t } = useTranslation()
  const tr = (key: string) => t('coreEditor.blaze.' + key)
  const [initialDraft] = useState(() => initialProxyDraft(item))
  const [draft, setDraft] = useState<Draft>(initialDraft)
  const [saving, setSaving] = useState(false)
  const dirty = JSON.stringify(draft) !== JSON.stringify(initialDraft)
  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => { onDirtyChange(false) }, [onDirtyChange])
  const port = Number(draft.port)
  const validPort = /^\d+$/.test(draft.port) && Number.isInteger(port) && port >= 1024 && port <= 65535
  const users = accountEdits(draft.accounts)
  const validNew = !!draft.name.trim() && !!users
  const setAccounts = (accounts: ProxyAccount[]) => setDraft(value => ({ ...value, accounts }))
  const canSave = !saving && validPort && validNew && (item === 'new' || dirty)

  async function save() {
    if (!canSave || !users) return
    setSaving(true)
    try {
      const change: BlazeInboundChange = item === 'new'
        ? { operation: 'local_proxy_create', name: draft.name.trim(), kind: draft.kind,
            port, users }
        : { operation: 'local_proxy_update', name: item.name, port, users }
      if (await onStage(change)) {
        toast.success(tr('draftStaged'))
        onClose()
      }
    } finally { setSaving(false) }
  }

  return <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open && !saving) onClose() }}
    title={item === 'new' ? t('coreEditor.presentation.localProxy') : 'HTTP / SOCKS5 / Mixed'}
    description={t("coreEditor.presentation.localHint")} size="md" inlinePersistValidation={false}
    initialData={initialDraft} getCurrentData={() => draft}
    footerExtra={<Button type="button" disabled={!canSave} onClick={() => void save()}>
      {tr('draftStage')}
    </Button>}>
    <div className="space-y-3">
      <label className="block space-y-1 text-sm"><span>{tr('outboundName')}</span>
        <Input value={draft.name} onChange={event => setDraft(value => ({ ...value, name: event.target.value }))}
          maxLength={128} disabled={item !== 'new' || saving} />
      </label>
      <CoreEditorSelect<ProxyEntry['kind']> label={tr('routeProtocol')} value={draft.kind} disabled={item !== 'new' || saving}
        options={[{ value: 'mixed', label: 'Mixed (HTTP + SOCKS5)' }, { value: 'socks', label: 'SOCKS5' }, { value: 'http', label: 'HTTP' }]}
        onValueChange={kind => setDraft(value => ({ ...value, kind }))} />
      <label className="block space-y-1 text-sm"><span>{t('coreEditor.presentation.port')} · 127.0.0.1</span>
        <Input inputMode="numeric" aria-invalid={!!draft.port && !validPort} value={draft.port} onChange={event => setDraft(value => ({ ...value, port: event.target.value }))} disabled={saving} />
      </label>
      {!!draft.port && !validPort && <p role="alert" className="text-xs text-destructive">TCP 1024–65535</p>}
      <ProxyAccounts accounts={draft.accounts} minimum={1} keep={t('coreEditor.presentation.keep')} disabled={saving}
        labels={{
          username: t('coreEditor.presentation.username'), password: t('coreEditor.presentation.password'),
          add: t('coreEditor.inbound.mixed.addAccount'), remove: t('coreEditor.inbound.mixed.removeAccount'),
          empty: t('coreEditor.inbound.mixed.noAccounts'),
        }}
        renderActions={item === 'new' || dirty ? undefined : source =>
          <div className="col-span-full flex flex-wrap items-center gap-2 text-xs">
            {tr('presetLinkToField')}
            {(['username', 'password'] as const).map(field =>
              <Button key={field} type="button" variant="outline" size="sm"
                onClick={() => {
                  onClose()
                  onBindPreset(item.name, item.account_count ? `/protocol/users/${source}/${field}` : `/protocol/${field}`)
                }}>
                {t('coreEditor.presentation.' + field)}
              </Button>)}
          </div>}
        onAdd={() => setAccounts([...draft.accounts, generateMixedAccountCredentials()])}
        onEdit={(index, patch) => setAccounts(draft.accounts.map((row, i) => i === index ? { ...row, ...patch } : row))}
        onRemove={index => setAccounts(draft.accounts.filter((_, i) => i !== index))} />
      {draft.accounts.length > 1 && <p role="status" className="text-xs text-muted-foreground">{t('coreEditor.presentation.multiProxy')}</p>}
    </div>
  </CoreEditorFormDialog>
}
