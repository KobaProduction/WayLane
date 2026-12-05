import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Label } from '@/components/ui/label'
import { BlazeCoreAccountingSettings } from '@/features/nodes/components/blazecore-accounting-settings'
import { getGetTrafficAccountingQueryKey, useGetTrafficAccounting, useModifyTrafficAccounting } from '@/service/api'

export default function TrafficAccounting() {
  const { t } = useTranslation()
  const key = 'settings.trafficAccounting'
  const queryClient = useQueryClient()
  const { data, isLoading, isError, refetch } = useGetTrafficAccounting()
  const [draft, setDraft] = useState<boolean | null>(null)
  const { mutate, isPending } = useModifyTrafficAccounting({
    mutation: {
      onSuccess: updated => {
        queryClient.setQueryData(getGetTrafficAccountingQueryKey(), updated)
        setDraft(null)
        void queryClient.invalidateQueries({ queryKey: getGetTrafficAccountingQueryKey() })
        void queryClient.invalidateQueries({
          predicate: query => typeof query.queryKey[0] === 'string' && query.queryKey[0].startsWith('/api/node-registry/'),
        })
        toast.success(t(key + '.saveSuccess'))
      },
      onError: () => toast.error(t(key + '.saveFailed')),
    },
  })

  if (isLoading) return <div className="space-y-4 p-4 sm:p-6"><Skeleton className="h-6 w-48" /><Skeleton className="h-28 w-full" /></div>
  if (isError || !data) return (
    <div className="space-y-3 p-4 sm:p-6">
      <p role="alert" className="text-sm text-destructive">{t(key + '.loadFailed')}</p>
      <Button variant="outline" onClick={() => void refetch()}>{t(key + '.retry')}</Button>
    </div>
  )

  const enabled = draft ?? data.enabled
  const dirty = enabled !== data.enabled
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
            checked={enabled} onCheckedChange={setDraft} disabled={isPending} className="shrink-0" />
        </div>
        <p className="mt-4 border-t pt-3 text-sm">
          {t(key + '.currentMode')}: <span className="font-medium">{t(key + (data.enabled ? '.active' : '.diagnostic'))}</span>
        </p>
      </div>
      <div className="space-y-2 text-sm text-muted-foreground">
        <p>{t(key + '.baseline')}</p>
        <p>{t(key + '.limits')}</p>
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="outline" disabled={!dirty || isPending} onClick={() => setDraft(null)}>{t(key + '.cancel')}</Button>
        <Button disabled={!dirty || isPending} onClick={() => mutate({ data: { enabled } })}>{t(key + (isPending ? '.saving' : '.save'))}</Button>
      </div>
      <BlazeCoreAccountingSettings />
    </section>
  )
}
