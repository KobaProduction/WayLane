import { Button } from '@/shared/ui/button'
import { Switch } from '@/shared/ui/switch'
import { Tabs, TabsList, TabsTrigger } from '@/shared/ui/tabs'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/shared/ui/alert-dialog'
import type { PolicyLanguage } from '../model/response-policy-contract'
import type { ResponsePolicyEditorModel, ResponsePolicyTab } from '../model/use-response-policy-editor'
import { PolicyRulesPanel, PolicyMessagesPanel, PolicyExternalPanel, PolicyPreviewPanel } from './response-policy-panels'

interface EditorProps {
  model: ResponsePolicyEditorModel
  tab: ResponsePolicyTab
  navigate: (nextTab: ResponsePolicyTab, language?: PolicyLanguage) => void
}

export function ResponsePolicyEditor({ model, tab, navigate }: EditorProps) {
  const {
    tc, canUpdate, canEdit, dirty, saved, draft, loading, saving, error, conflict, validation,
    fetchCurrent, save, confirmDiscard, setConfirmDiscard, confirmEnable, setConfirmEnable, changeEnabled,
  } = model
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border p-4">
        <div className="space-y-1">
          <p className="font-semibold">{tc('behaviorTitle')}</p>
          <p className="max-w-2xl text-sm text-muted-foreground">{tc('behaviorDesc')}</p>
          <p className="text-xs text-muted-foreground" role="status">{loading && !saved ? tc('loading') : dirty ? tc('unsaved') : tc('saved')} · {tc('revision')} {saved?.revision ?? '—'}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="outline" disabled={loading || saving} onClick={() => dirty ? setConfirmDiscard(true) : void fetchCurrent()}>{conflict ? tc('loadServer') : tc('refresh')}</Button>
          {canUpdate && <Button type="button" size="sm" disabled={!dirty || saving || loading || conflict || validation.length > 0} onClick={() => draft.enabled && !saved?.config.enabled ? setConfirmEnable(true) : void save()}>{saving ? tc('saving') : tc('save')}</Button>}
        </div>
      </div>
      {error && <p role="alert" className="rounded-lg border border-destructive/50 p-3 text-sm text-destructive">{tc(error)} {conflict && tc('conflictDraft')}</p>}
      {validation.length > 0 && <div role="alert" className="rounded-lg border border-destructive/50 p-3 text-sm text-destructive"><p className="font-semibold">{tc('validationTitle')}</p><ul className="mt-2 list-disc space-y-1 pl-5">{validation.map((error, i) => <li key={i}>{error}</li>)}</ul></div>}
      {saved && <>
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4">
          <div className="space-y-1"><h2 className="font-medium">{tc('policyTitle')}</h2><p className="text-xs text-muted-foreground">{tc('policyDesc')}</p></div>
          <label className="flex items-center gap-3 text-sm"><Switch checked={draft.enabled} disabled={!canEdit} onCheckedChange={changeEnabled} />{draft.enabled ? tc('enabled') : tc('disabled')}</label>
        </section>
        <Tabs value={tab} onValueChange={value => navigate(value as ResponsePolicyTab)} className="space-y-4">
          <TabsList className="h-auto w-full flex-wrap justify-start gap-1" aria-label={tc('tabsLabel')}>
            <TabsTrigger value="rules">{tc('rulesTab')}</TabsTrigger>
            <TabsTrigger value="messages">{tc('messagesTab')}</TabsTrigger>
            <TabsTrigger value="external">{tc('externalTab')}</TabsTrigger>
            <TabsTrigger value="preview">{tc('previewTab')}</TabsTrigger>
          </TabsList>
          <PolicyRulesPanel model={model} openMessages={() => navigate('messages')} />
          <PolicyMessagesPanel model={model} onLanguageChange={language => navigate(tab, language)} />
          <PolicyExternalPanel model={model} />
          <PolicyPreviewPanel model={model} />
        </Tabs>
      </>}
      <AlertDialog open={confirmDiscard} onOpenChange={setConfirmDiscard}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{tc('discardTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{tc('discardDesc')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tc('keepEditing')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void fetchCurrent()}>{tc('loadServer')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={confirmEnable} onOpenChange={setConfirmEnable}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{tc('confirmEnableTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{tc('confirmEnableDesc')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tc('cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void save()}>{tc('confirmEnable')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
