import { TabsContent } from '@/shared/ui/tabs'
import { Link } from 'react-router'
import { TlsPemFields } from './tls-pem-fields'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/shared/ui/alert-dialog'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { TlsPresetPicker } from './tls-preset-picker'
import type { TlsWorkspaceState } from '../model/use-tls-workspace'

export function TlsWebhookTab({ state }: { state: TlsWorkspaceState }) {
  const { activeId, presets, choosePreset, busy, generateToken, webhookToken, certificate, privateKey, updateViaWebhook } = state
  return (
    <TabsContent value="webhook" className="space-y-4">
      <TlsPresetPicker presets={presets} value={activeId} onChange={choosePreset} />
      {!activeId && <div className="rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
        Выберите сертификат выше или добавьте его в <Link className="text-primary underline" to="/tls-presets">каталоге</Link>.
      </div>}
      {activeId && <>
      <section className="bg-card space-y-3 rounded-xl border p-5">
        <h2 className="font-semibold">Сервисное обновление / Webhook</h2>
        <p className="text-muted-foreground text-sm">
          Отдельный Bearer-токен даёт только право заменить сертификат этого пресета.
          Отправляйте POST в <code className="break-all">/api/tls-presets/{activeId}/webhook</code> с JSON
          <code> certificate</code> и <code>private_key</code>. Панель автоматически обновит ядра, использующие сертификат.
        </p>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button variant="outline" disabled={busy}>Перевыпустить сервисный токен</Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Перевыпустить токен этого сертификата?</AlertDialogTitle>
              <AlertDialogDescription>Предыдущий сервисный токен перестанет работать. Новый будет отображён однократно — заранее подготовьте защищённое хранилище.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Отмена</AlertDialogCancel>
              <AlertDialogAction onClick={() => void generateToken()}>Перевыпустить токен</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        {webhookToken && (
          <div className="space-y-2">
            <p className="text-xs">Сохраните секрет в защищённом хранилище. После ухода со страницы он не отображается.</p>
            <Input readOnly type="password" aria-label="Одноразовый сервисный токен" value={webhookToken} />
            <Button size="sm" variant="outline" onClick={() => void navigator.clipboard.writeText(webhookToken)}>Копировать токен</Button>
            <TlsPemFields state={state} />
            <Button size="sm" variant="outline" disabled={busy || !certificate.trim() || !privateKey.trim()}
              onClick={() => void updateViaWebhook()}>Применить PEM через сервисный webhook</Button>
          </div>
        )}
      </section>
      </>}
    </TabsContent>
  )
}
