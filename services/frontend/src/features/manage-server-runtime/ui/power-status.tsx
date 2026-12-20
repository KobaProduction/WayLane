import { runtimeKeys } from '@/entities/node'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, CircleAlert, LoaderCircle, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import type { PowerAction } from '../api/core-command'
import type { PowerStage } from '../api/power-progress'

type Progress = { action: PowerAction; steps: PowerStage[]; result?: 'error' }
const key = (uuid: string) => runtimeKeys.progress(uuid)

export function usePowerStatus(uuid: string) {
  const client = useQueryClient()
  const apply = (next: (old?: Progress | null) => Progress | null) => client.setQueryData<Progress | null>(key(uuid), next)
  return {
    start: (action: PowerAction) => {
      client.setQueryData(runtimeKeys.change(uuid), null)
      apply(() => ({ action, steps: [] }))
    },
    progress: (stage: PowerStage) => apply(old => old && !old.result ? { ...old, steps: [...new Set([...old.steps, stage])] } : old ?? null),
    done: (result: 'ok' | 'error') => apply(old => old && result === 'error' ? { ...old, result } : null),
  }
}

export function PowerStatus({ uuid }: { uuid: string }) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const { data } = useQuery<Progress | null>({ queryKey: key(uuid), enabled: false, queryFn: () => null, gcTime: 60000 })
  if (!data) return null
  const failed = data.result === 'error'
  const text = failed ? 'runtime.failed' : 'power.sending'
  return <div role={failed ? 'alert' : 'status'} className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border bg-muted/30 px-3 py-2 text-sm">
    {!data.result && <strong className="font-medium">{t('runtime.' + data.action)}</strong>}
    {!data.steps.length && !data.result && <span className="text-muted-foreground">{t(text)}</span>}
    {data.steps.map((step, index) => <span className="inline-flex items-center gap-1.5" key={step}>
      {index < data.steps.length - 1 ? <Check className="size-4 text-emerald-500" /> :
        failed ? <CircleAlert className="size-4 text-destructive" /> : <LoaderCircle className="size-4 animate-spin" />}
      {t('power.' + step)}
    </span>)}
    {data.result && <><span className={failed ? 'text-destructive' : 'text-muted-foreground'}>{t(text)}</span>
      <Button className="ms-auto" variant="ghost" size="icon" aria-label={t('close')} onClick={() => client.setQueryData(key(uuid), null)}><X /></Button></>}
  </div>
}
