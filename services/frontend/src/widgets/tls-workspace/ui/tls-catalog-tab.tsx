import { TabsContent } from '@/shared/ui/tabs'
import { Badge } from '@/shared/ui/badge'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/shared/ui/alert-dialog'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Textarea } from '@/shared/ui/textarea'
import { TlsPresetPicker } from './tls-preset-picker'
import type { TlsWorkspaceState } from '../model/use-tls-workspace'

function TlsCertificateDetails({ selected, expiry }: Pick<TlsWorkspaceState, 'expiry'> & { selected: NonNullable<TlsWorkspaceState['selected']> }) {
  return (
    <div className="space-y-3 rounded-md border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">{selected.name} · ревизия {selected.revision}</p>
        <Badge variant={expiry === 'expired' ? 'red'
          : expiry === 'soon' ? 'yellow' : 'outline'}>
          {expiry === 'expired' ? 'Срок истёк'
            : expiry === 'soon' ? 'Срок менее 30 дней'
              : expiry === 'valid' ? 'Срок более 30 дней' : 'Срок неизвестен'}
        </Badge>
      </div>
      <p><span className="text-muted-foreground">Истекает:</span> {Number.isFinite(Date.parse(selected.not_after)) ? new Date(selected.not_after).toLocaleString() : 'неизвестно'}</p>
      <p className="break-words"><span className="text-muted-foreground">Subject:</span> {selected.subject}</p>
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">Идентификатор и отпечаток сертификата</summary>
        <p className="mt-2 break-all font-mono">ID: {selected.id}</p>
        <p className="mt-1 break-all font-mono">SHA-256: {selected.fingerprint_sha256}</p>
      </details>
      <p className="text-xs text-muted-foreground">Оценка учитывает только срок действия, не доверие цепочке и не доставку сертификата на Node.</p>
    </div>
  )
}

type CatalogProps = { state: TlsWorkspaceState; permissions: Record<'create' | 'update' | 'delete', boolean> }

function TlsCertificateCatalog({ state, permissions }: CatalogProps) {
  const { selectPreset, setName, setRenamedName, setCertificate, setPrivateKey, setWebhookToken, setApplyResult, setDraftRevision, presets, activeId, choosePreset, selected, expiry, renamedName, renamePreset, busy, bindings, deletePreset } = state
  function startCertificate() {
    selectPreset('')
    setName('')
    setRenamedName('')
    setCertificate('')
    setPrivateKey('')
    setWebhookToken('')
    setDraftRevision(null)
    setApplyResult([])
  }
  return (
    <section className="bg-card space-y-4 rounded-xl border p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold">Каталог пресетов</h2>
        {permissions.create && <Button variant="outline" onClick={startCertificate}>Новый сертификат</Button>}
      </div>
      <TlsPresetPicker presets={presets} value={activeId} onChange={choosePreset} />
      {selected && (
        <div className="flex flex-wrap gap-2">
          {permissions.update && <><Input className="min-w-52 flex-1" value={renamedName} onChange={e => setRenamedName(e.target.value)} aria-label="Новое название пресета" />
          <Button variant="outline" disabled={busy || !renamedName.trim()} onClick={() => void renamePreset()}>Переименовать</Button></>}
          {permissions.delete && <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="destructive" disabled={busy || bindings.length > 0}>Удалить</Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Удалить TLS-сертификат?</AlertDialogTitle>
                <AlertDialogDescription>Пресет будет удалён без возможности отмены. Привязанные сертификаты удалять нельзя.</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Отмена</AlertDialogCancel>
                <AlertDialogAction onClick={() => void deletePreset()}>Удалить пресет</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>}
        </div>
      )}
      {selected && <TlsCertificateDetails selected={selected} expiry={expiry} />}
    </section>

  )
}

function TlsCertificatePem({ state }: { state: TlsWorkspaceState }) {
  const { activeId, name, setName, selected, draftRevision, setDraftRevision, certificate, setCertificate, privateKey, setPrivateKey, busy, saveCertificate } = state
  const staleDraft = !!selected && draftRevision !== null && selected.revision !== draftRevision
  const clearDraft = () => { setCertificate(''); setPrivateKey(''); setDraftRevision(null) }
  return (
    <section className="bg-card space-y-4 rounded-xl border p-5">
      <h2 className="font-semibold">{activeId ? 'Обновить сертификат' : 'Новый сертификат'}</h2>
      {!activeId && <label className="block space-y-2 text-sm">
        <span>Название</span>
        <Input value={name} onChange={e => setName(e.target.value)} placeholder="Например, edge.example.com / wildcard" />
      </label>}
      <div className="grid gap-4 lg:grid-cols-2">
        <label className="space-y-2 text-sm">
          <span>Публичный сертификат (PEM)</span>
          <Textarea className="min-h-48 font-mono text-xs" value={certificate}
            onChange={e => setCertificate(e.target.value)} placeholder="-----BEGIN CERTIFICATE-----" />
        </label>
        <label className="space-y-2 text-sm">
          <span>Закрытый ключ (PEM)</span>
          <Textarea className="min-h-48 font-mono text-xs" value={privateKey}
            onChange={e => setPrivateKey(e.target.value)} placeholder="-----BEGIN PRIVATE KEY-----" />
        </label>
      </div>
      <p className="text-muted-foreground text-xs">Сертификат и ключ должны соответствовать друг другу и быть действительными. Закрытый ключ никогда не возвращается через API.</p>
      {staleDraft && <p role="alert" className="text-sm text-destructive">Ревизия изменилась. Сбросьте ввод, проверьте сертификат и повторите замену.</p>}
      {(certificate || privateKey) && <Button variant="ghost" disabled={busy} onClick={clearDraft}>Сбросить ввод</Button>}
      {activeId ? <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button disabled={busy || staleDraft || !certificate.trim() || !privateKey.trim()}>Заменить PEM и создать ревизию</Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Заменить сертификат и приватный ключ?</AlertDialogTitle>
            <AlertDialogDescription>Новая ревизия будет сохранена в Backend. Для привязанных Node обновление Xray будет поставлено в очередь, а TLS-handshake ещё не подтверждён. Проверьте клиентские подключения после применения.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Отмена</AlertDialogCancel>
            <AlertDialogAction onClick={() => void saveCertificate()}>Создать новую ревизию</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog> : <Button disabled={busy || !name.trim() || !certificate.trim() || !privateKey.trim()}
        onClick={() => void saveCertificate()}>Сохранить сертификат</Button>}
    </section>
  )
}

export function TlsCatalogTab({ state, permissions }: CatalogProps) {
  return <TabsContent value="catalog" className="space-y-4">
    <TlsCertificateCatalog {...{ state, permissions }} />
    {(state.activeId ? permissions.update : permissions.create) && <TlsCertificatePem state={state} />}
  </TabsContent>
}
