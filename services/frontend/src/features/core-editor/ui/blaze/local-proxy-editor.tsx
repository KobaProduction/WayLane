import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import type { BlazeInboundChange } from '../../lib/blaze-document-draft'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'

export type ProxyEntry = { name: string; kind: 'mixed' | 'socks'; address: string; has_credentials: boolean }
type Draft = { name: string; kind: ProxyEntry['kind']; port: string; username: string; password: string }

function initialProxyDraft(item: ProxyEntry | 'new', kind: ProxyEntry['kind']): Draft {
  return item === 'new'
    ? { name: '', kind, port: '', username: '', password: '' }
    : { name: item.name, kind: item.kind, port: item.address.split(':').slice(-1)[0] ?? '', username: '', password: '' }
}

/** Auth fields are write-only. The enclosing shared editor owns loading, table and revision. */
export function BlazeCoreLocalProxyDialog({ item, kind = 'mixed', onClose, onStage, onDirtyChange }: {
  item: ProxyEntry | 'new'
  kind?: ProxyEntry['kind']
  onClose: () => void
  onStage: (change: BlazeInboundChange) => Promise<boolean>
  onDirtyChange: (dirty: boolean) => void
}) {
  const { t } = useTranslation()
  const tr = (key: string) => t('coreEditor.blaze.' + key)
  const [initialDraft] = useState(() => initialProxyDraft(item, kind))
  const [draft, setDraft] = useState<Draft>(initialDraft)
  const [saving, setSaving] = useState(false)
  const dirty = JSON.stringify(draft) !== JSON.stringify(initialDraft)
  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => { onDirtyChange(false) }, [onDirtyChange])
  const port = Number(draft.port)
  const validPort = /^\d+$/.test(draft.port) && Number.isInteger(port) && port >= 1024 && port <= 65535
  const validNew = item === 'new' ? !!draft.name.trim() && !!draft.username && !!draft.password : true
  const canSave = !saving && validPort && validNew && (item === 'new' || dirty)

  async function save() {
    if (!canSave) return
    setSaving(true)
    try {
      const change: BlazeInboundChange = item === 'new'
        ? { operation: 'local_proxy_create', name: draft.name.trim(), kind: draft.kind,
            port, username: draft.username, password: draft.password }
        : { operation: 'local_proxy_update', name: item.name, port,
            ...(draft.username ? { username: draft.username } : {}),
            ...(draft.password ? { password: draft.password } : {}) }
      if (await onStage(change)) {
        toast.success(tr('draftStaged'))
        onClose()
      }
    } finally { setSaving(false) }
  }

  return <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open && !saving) onClose() }}
    title={item === 'new' ? t('coreEditor.presentation.localProxy') : 'Mixed / SOCKS5'}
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
      <label className="block space-y-1 text-sm"><span>{tr('routeProtocol')}</span>
        <select className="h-9 w-full rounded-md border bg-background px-2" value={draft.kind} disabled={item !== 'new' || saving}
          onChange={event => setDraft(value => ({ ...value, kind: event.target.value as ProxyEntry['kind'] }))}>
          <option value="mixed">Mixed (HTTP + SOCKS5)</option><option value="socks">SOCKS5</option>
        </select>
      </label>
      <label className="block space-y-1 text-sm"><span>{t('coreEditor.presentation.port')} · 127.0.0.1</span>
        <Input inputMode="numeric" aria-invalid={!!draft.port && !validPort} value={draft.port} onChange={event => setDraft(value => ({ ...value, port: event.target.value }))} disabled={saving} />
      </label>
      {!!draft.port && !validPort && <p role="alert" className="text-xs text-destructive">TCP 1024–65535</p>}
      <label className="block space-y-1 text-sm"><span>{t('coreEditor.presentation.username')}</span>
        <Input placeholder={item === "new" ? "" : t("coreEditor.presentation.keep")} autoComplete="off" maxLength={255} value={draft.username} onChange={event => setDraft(value => ({ ...value, username: event.target.value }))} disabled={saving} />
      </label>
      <label className="block space-y-1 text-sm"><span>{t('coreEditor.presentation.password')}</span>
        <Input type="password" placeholder={item === "new" ? "" : t("coreEditor.presentation.keep")} autoComplete="new-password" maxLength={255} value={draft.password}
          onChange={event => setDraft(value => ({ ...value, password: event.target.value }))} disabled={saving} />
      </label>
      {item === 'new' && <p className="text-xs text-muted-foreground">
        {t('coreEditor.presentation.localHint')}
      </p>}
    </div>
  </CoreEditorFormDialog>
}
