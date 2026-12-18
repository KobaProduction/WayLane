import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Label } from '@/shared/ui/label'
import { Skeleton } from '@/shared/ui/skeleton'
import { Switch } from '@/shared/ui/switch'
import { useTrafficAccountingSettings } from '../model/use-traffic-accounting-settings'

const key = 'settings.trafficAccounting'

function AccountingUnavailable({ retry }: { retry: () => void }) {
  const { t } = useTranslation()
  return <div className="space-y-3 p-4 sm:p-6">
    <p role="alert" className="text-sm text-destructive">{t(key + '.loadFailed')}</p>
    <Button variant="outline" onClick={retry}>{t(key + '.retry')}</Button>
  </div>
}

export function TrafficAccountingSettings({ children }: { children?: ReactNode }) {
  const { t } = useTranslation()
  const form = useTrafficAccountingSettings()
  if (form.query.isLoading) return <div className="space-y-4 p-4 sm:p-6"><Skeleton className="h-6 w-48" /><Skeleton className="h-28 w-full" /></div>
  if (form.query.isError || form.current === undefined) return <AccountingUnavailable retry={() => void form.query.refetch()} />

  return (
    <section className="max-w-3xl space-y-5 p-4 sm:p-6 lg:py-8">
      <p className="text-muted-foreground text-sm">{t(key + '.description')}</p>
      <div className="rounded-lg border p-4">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <Label htmlFor="traffic-accounting-enabled">{t(key + '.enabled')}</Label>
            <p className="text-muted-foreground text-sm" id="traffic-accounting-description">{t(key + '.enabledDescription')}</p>
          </div>
          <Switch id="traffic-accounting-enabled" aria-describedby="traffic-accounting-description"
            checked={form.enabled} onCheckedChange={form.setDraft}
            disabled={!form.editable || form.pending} className="shrink-0" />
        </div>
        <p className="mt-4 border-t pt-3 text-sm">
          {t(key + '.currentMode')}: <span className="font-medium">{t(key + (form.current ? '.active' : '.diagnostic'))}</span>
        </p>
      </div>
      <div className="space-y-2 text-sm text-muted-foreground">
        <p>{t(key + '.baseline')}</p>
        <p>{t(key + '.limits')}</p>
      </div>
      {form.editable && <div className="flex justify-end gap-2">
        <Button variant="outline" disabled={!form.dirty || form.pending} onClick={form.discard}>{t(key + '.cancel')}</Button>
        <Button data-testid="traffic-accounting-save" disabled={!form.canSave} onClick={form.save}>{t(key + (form.pending ? '.saving' : '.save'))}</Button>
      </div>}
      {children}
    </section>
  )
}
