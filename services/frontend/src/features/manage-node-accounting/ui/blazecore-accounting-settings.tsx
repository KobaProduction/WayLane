import { useState } from 'react'
import { useQuery, useMutation } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { $fetch } from '@/shared/api/http'
import { useAdmin } from '@/entities/administrator'
import { hasPermission } from '@/entities/administrator'
import { Button } from '@/shared/ui/button'
import { Switch } from '@/shared/ui/switch'
import { Label } from '@/shared/ui/label'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/shared/ui/alert-dialog'

const path = '/api/settings/blazecore-traffic-accounting'

export function BlazeCoreAccountingSettings() {
  const { t } = useTranslation()
  const tr = (key: string) => t('nodes.blazecore.' + key)
  const { admin } = useAdmin()
  const editable = hasPermission(admin, 'settings', 'update')
  const query = useQuery({ queryKey: [path], queryFn: () => $fetch<{ enabled: boolean }>(path), retry: false })
  const [draft, setDraft] = useState<boolean | null>(null)
  const current = query.data?.enabled
  const enabled = draft ?? current ?? false
  const dirty = current !== undefined && enabled !== current
  const mutation = useMutation({
    mutationFn: (next: boolean) => $fetch<{ enabled: boolean }>(path, { method: 'PUT', body: { enabled: next } }),
    onSuccess: async () => { setDraft(null); await query.refetch(); toast.success(t('settings.trafficAccounting.saveSuccess')) },
    onError: () => toast.error(tr('saveFailed')),
  })
  return <section className="space-y-3 rounded-lg border p-4">
    <h2 className="text-sm font-semibold">{tr('billingTitle')}</h2>
    <p className="text-xs text-muted-foreground">{tr('billingDescription')}</p>
    {query.isError && <p role="alert" className="text-sm text-destructive">{tr('loadFailed')}</p>}
    <div className="flex items-center justify-between gap-3">
      <Label htmlFor="blazecore-accounting-enabled">{tr(current ? 'billingEnabled' : 'diagnostic')}</Label>
      <Switch id="blazecore-accounting-enabled" checked={enabled} onCheckedChange={setDraft}
        disabled={!editable || current === undefined || query.isFetching || mutation.isPending} />
    </div>
    {editable && <div className="flex justify-end gap-2">
      <Button variant="outline" disabled={!dirty || mutation.isPending} onClick={() => setDraft(null)}>{tr('cancel')}</Button>
      <AlertDialog>
        <AlertDialogTrigger asChild><Button disabled={!dirty || mutation.isPending}>{t('settings.trafficAccounting.save')}</Button></AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>{tr('billingTitle')}</AlertDialogTitle><AlertDialogDescription>{tr('billingWarning')}</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>{tr('cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => mutation.mutate(enabled)}>{tr('confirm')}</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>}
  </section>
}
