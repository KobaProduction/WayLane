import { Textarea } from '@/shared/ui/textarea'
import type { TlsWorkspaceState } from '../model/use-tls-workspace'

export function TlsPemFields({ state }: { state: TlsWorkspaceState }) {
  const { certificate, setCertificate, privateKey, setPrivateKey } = state
  return <div className="grid gap-4 lg:grid-cols-2">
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
}
