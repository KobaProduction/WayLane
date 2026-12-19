import { coreConfigurationListUrl } from '@/entities/core-config'
import { Link } from 'react-router'
import { TabsContent } from '@/shared/ui/tabs'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/shared/ui/alert-dialog'
import { Button } from '@/shared/ui/button'
import { TlsPresetPicker } from './tls-preset-picker'
import type { TlsBinding, TlsTarget } from '@/entities/tls'
import type { TlsWorkspaceState } from '../model/use-tls-workspace'

function TlsBindingRow({ b, targets, busy, unbind, canUpdate }: { b: TlsBinding; targets: TlsTarget[]; busy: boolean; canUpdate: boolean; unbind: (binding: TlsBinding) => Promise<void> }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-md border p-3 text-sm">
      <div className="min-w-0 flex-1 space-y-1">
        <div>{targets.find(t => t.node_uuid === b.node_uuid)?.node_name ?? b.node_uuid} · {b.inbound_tag}</div>
        <div className="text-muted-foreground text-xs">{b.preset_name} · ревизия {b.revision} · доставка TLS не проверена</div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Link className="text-sm underline" to={`/nodes/registry/${encodeURIComponent(b.node_uuid)}?tab=tls`}>TLS на Node</Link>
        {canUpdate && <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button variant="outline" size="sm" disabled={busy}>Отключить</Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Снять TLS-привязку?</AlertDialogTitle>
              <AlertDialogDescription>Сертификат будет отвязан от inbound {b.inbound_tag}. Изменение попадёт в очередь Node и может повлиять на VPN-подключения.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Отмена</AlertDialogCancel>
              <AlertDialogAction onClick={() => void unbind(b)}>Снять привязку</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>}
      </div>
    </div>
  )
}

export function TlsBindingTab({ state, canUpdate }: { state: TlsWorkspaceState; canUpdate: boolean }) {
  const { activeId, presets, choosePreset, selectTab, targets, selectedTarget, setSelectedTarget, bind, unbind, busy, bindings, applyAll, applyResult } = state
  return (
    <TabsContent value="bindings" className="space-y-4">
      <TlsPresetPicker presets={presets} value={activeId} onChange={choosePreset} />
      {!activeId && <div className="rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
        Выберите TLS-сертификат в <button type="button" className="text-primary underline" onClick={() => selectTab('catalog')}>каталоге</button>, затем назначьте его на Node.
      </div>}
      {activeId && <>
      <section className="bg-card space-y-4 rounded-xl border p-5">
        <h2 className="font-semibold">Назначение на ноды</h2>
        <p className="text-muted-foreground text-sm">Выберите конкретный TLS-входящий интерфейс. Изменения применяются только к выбранным нодам.</p>
        {canUpdate && <div className="flex flex-col gap-3 sm:flex-row">
          <select className="bg-background min-w-0 flex-1 rounded-md border p-2 text-sm" value={selectedTarget} onChange={e => setSelectedTarget(e.target.value)}>
            <option value="">Выберите ноду и TLS-inbound</option>
            {targets.map(t => <option key={t.node_uuid + ':' + t.inbound_tag} value={t.node_uuid + '|' + t.inbound_tag}>
              {t.node_name} · {t.inbound_tag} · {t.core_id == null ? 'Node Core' : 'Core #' + t.core_id} · {t.runtime_status}
            </option>)}
          </select>
          <Button disabled={busy || !selectedTarget} onClick={() => void bind()}>Подключить</Button>
        </div>}
        {canUpdate && !targets.length && <p className="text-muted-foreground text-sm">У нод пока нет TLS-inbound. Добавьте TLS в редакторе <Link className="underline" to={coreConfigurationListUrl()}>ядра</Link>.</p>}
        <div className="space-y-2">
          {bindings.map(binding => (
            <TlsBindingRow key={binding.node_uuid + ':' + binding.inbound_tag} b={binding} targets={targets} busy={busy} unbind={unbind} canUpdate={canUpdate} />
          ))}
        </div>
        {canUpdate && <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button variant="outline" disabled={busy || !bindings.length}>Повторно применить на всех привязанных Node</Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Поставить TLS-обновление в очередь всех привязанных Node?</AlertDialogTitle>
              <AlertDialogDescription>Изменение затронет {bindings.length} привязок. Результат применения и TLS-handshake потребуется проверить отдельно.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Отмена</AlertDialogCancel>
              <AlertDialogAction onClick={() => void applyAll()}>Поставить в очередь</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>}
        {!!applyResult.length && (
          <div aria-label="Результаты применения" className="space-y-2 text-sm">
            {applyResult.map(r => <div key={r.node_uuid} className="rounded-md border p-2">
              {targets.find(item => item.node_uuid === r.node_uuid)?.node_name ?? r.node_uuid}:
              {' '}{r.status === 'pending' ? 'ожидает подтверждения Node' : r.status}
            </div>)}
          </div>
        )}
      </section>
      </>}
    </TabsContent>
  )
}
