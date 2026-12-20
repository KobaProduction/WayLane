import { Button } from '@/shared/ui/button'
import type { TlsWorkspaceState } from '../model/use-tls-workspace'

export function TlsStatus({ state }: { state: TlsWorkspaceState }) {
  const { error, loading, loaded, load, notice } = state
  return <>
    {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive p-3 text-sm text-destructive">
      <span>{error}</span>
      <Button type="button" size="sm" variant="outline" disabled={loading} onClick={() => void load().catch(() => {})}>Повторить загрузку</Button>
    </div>}
    {loading && !loaded && <p role="status" className="text-sm text-muted-foreground">Загрузка каталога TLS…</p>}
    {notice && <div role="status" className="rounded-md border p-3 text-sm">{notice}</div>}
  </>
}
