import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Textarea } from '@/shared/ui/textarea'
import { Badge } from '@/shared/ui/badge'
import { TabsContent } from '@/shared/ui/tabs'
import {
  LANGUAGE_LABELS, POLICY_LANGUAGES, previewIsExplicitlyInert,
  type PolicyLanguage, type PolicyReason, type ResponseRule,
} from '../model/response-policy-contract'
import { formats, type ResponsePolicyEditorModel } from '../model/use-response-policy-editor'

interface PanelProps {
  model: ResponsePolicyEditorModel
}

export function PolicyRulesPanel({ model, openMessages }: PanelProps & { openMessages: () => void }) {
  const { tc, canUpdate, canEdit, draft, addRule } = model
  return (
    <TabsContent value="rules" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2"><div className="space-y-1"><h3 className="font-semibold">{tc('rulesTitle')}</h3><p className="text-sm text-muted-foreground">{tc('rulesDesc')}</p></div>{canUpdate && <Button size="sm" disabled={!canEdit} onClick={addRule}>{tc('addRule')}</Button>}</div>
      {draft.rules.length === 0 && <p role="status" className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">{tc('rulesEmpty')}</p>}
      <div className="space-y-3">
        {draft.rules.map((rule, index) => <PolicyRuleCard key={rule.id} model={model} rule={rule} index={index} openMessages={openMessages} />)}
      </div>
    </TabsContent>
  )
}

export function PolicyMessagesPanel({ model, onLanguageChange }: PanelProps & { onLanguageChange: (language: PolicyLanguage) => void }) {
  const {
    tc, canUpdate, canEdit, draft, reasons, describeReason, language,
    editedReason, setEditedReason, selectedNotice, changeNotice, fillNotice, deleteTranslation,
  } = model
  const hasTranslation = !!draft.notices[editedReason]?.[language]
  return (
    <TabsContent value="messages" className="space-y-4">
      <section className="space-y-3 rounded-lg border p-4">
        <h3 className="font-semibold">{tc('messagesTitle')}</h3>
        <p className="text-sm text-muted-foreground">{tc('messagesDesc')}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block space-y-1 text-sm">
            <span>{tc('reasonLabel')}</span>
            <select aria-label={tc('noticeReason')} className="bg-background h-10 w-full rounded-md border px-3" value={editedReason} onChange={event => setEditedReason(event.target.value as PolicyReason)}>
              {reasons.map(reason => <option key={reason} value={reason}>{describeReason(reason)}</option>)}
            </select>
          </label>
          <label className="block space-y-1 text-sm">
            <span>{tc('noticeLanguage')}</span>
            <select aria-label={tc('noticeLanguage')} className="bg-background h-10 w-full rounded-md border px-3" value={language} onChange={event => onLanguageChange(event.target.value as PolicyLanguage)}>
              {POLICY_LANGUAGES.map(lang => <option key={lang} value={lang}>{LANGUAGE_LABELS[lang]}</option>)}
            </select>
          </label>
        </div>
        <Badge variant="outline">{hasTranslation ? tc('noticePresent') : tc('noticeMissing')}</Badge>
        <label className="block space-y-1 text-sm"><span>{tc('subject')}</span><Input aria-label={tc('subject')} disabled={!canEdit} maxLength={256} value={selectedNotice.title} onChange={e=>changeNotice('title',e.target.value)} /></label>
        <label className="block space-y-1 text-sm"><span>{tc('lines')}</span><Textarea aria-label={tc('lines')} disabled={!canEdit} rows={6} value={selectedNotice.lines.join('\n')} onChange={e=>changeNotice('lines',e.target.value)} /></label>
        <p className="text-xs text-muted-foreground">{tc('noticeSecurity')}</p>
        {canUpdate && (
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" disabled={!canEdit} onClick={fillNotice}>{tc('safeFill')}</Button>
            {hasTranslation && <Button type="button" size="sm" variant="ghost" disabled={!canEdit} onClick={deleteTranslation}>{tc('deleteTranslation')}</Button>}
          </div>
        )}
      </section>
    </TabsContent>
  )
}

export function PolicyExternalPanel({ model }: PanelProps) {
  const { tc, canUpdate, canEdit, draft, newExternalCode, setNewExternalCode, removeExternalCode, addExternalCode } = model
  return (
    <TabsContent value="external" className="space-y-4">
      <section className="space-y-3 rounded-lg border p-4">
        <h3 className="font-semibold">{tc('externalTitle')}</h3>
        <p className="text-sm text-muted-foreground">{tc('externalDesc')}</p>
        <div className="flex flex-wrap gap-2">
          {draft.external_denial_codes.map(code => (
            <div key={code} className="flex items-center gap-2 rounded-md border px-3 py-2">
              <code className="break-all text-xs">{code}</code>
              {canUpdate && <Button variant="ghost" size="sm" disabled={!canEdit} onClick={() => removeExternalCode(code)}>{tc('remove')}</Button>}
            </div>
          ))}
        </div>
        {canUpdate && (
          <div className="flex flex-wrap gap-2">
            <Input className="min-w-0 flex-1" disabled={!canEdit} aria-label={tc('codeLabel')} placeholder="PAYMENT_REQUIRED" value={newExternalCode} maxLength={64} onChange={event => setNewExternalCode(event.target.value)} />
            <Button type="button" variant="outline" disabled={!canEdit} onClick={addExternalCode}>{tc('addCode')}</Button>
          </div>
        )}
        <p className="text-xs text-muted-foreground">{tc('externalWarning')}</p>
      </section>
    </TabsContent>
  )
}

export function PolicyPreviewPanel({ model }: PanelProps) {
  const {
    tc, reasons, describeReason, validation, draft, preview, previewPending, previewSignature, runPreview,
    previewAgent, setPreviewAgent, previewAccept, setPreviewAccept,
    previewFormat, setPreviewFormat, previewReason, setPreviewReason,
  } = model
  return (
    <TabsContent value="preview" className="space-y-4">
      <section className="space-y-3 rounded-lg border p-4"><h3 className="font-semibold">{tc('previewTitle')}</h3><p className="text-sm text-muted-foreground">{tc('previewDesc')}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block space-y-1 text-sm">
            <span>User-Agent</span>
            <Input aria-label={tc('previewUserAgent')} value={previewAgent} maxLength={512} onChange={event => setPreviewAgent(event.target.value)} />
          </label>
          <label className="block space-y-1 text-sm">
            <span>{tc('previewReason')}</span>
            <select aria-label={tc('previewReason')} value={previewReason} className="bg-background h-10 w-full rounded-md border px-3" onChange={event => setPreviewReason(event.target.value as PolicyReason)}>
              {reasons.map(reason => <option key={reason} value={reason}>{describeReason(reason)}</option>)}
            </select>
          </label>
          <label className="block space-y-1 text-sm">
            <span>{tc('previewFormat')}</span>
            <select aria-label={tc('previewFormat')} className="bg-background h-10 w-full rounded-md border px-3" value={previewFormat} onChange={event => setPreviewFormat(event.target.value as typeof previewFormat)}>
              {formats.map(value => <option key={value} value={value}>{tc(`format.${value}`)}</option>)}
            </select>
          </label>
          <label className="block space-y-1 text-sm">
            <span>HTTP Accept</span>
            <Input aria-label={tc('previewAccept')} value={previewAccept} maxLength={512} onChange={event => setPreviewAccept(event.target.value)} />
          </label>
        </div>
        <Button disabled={previewPending || validation.length>0} onClick={()=>void runPreview()}>{previewPending ? tc('previewRunning') : tc('previewRun')}</Button>
        {preview && preview.signature !== previewSignature && <p role="status" className="text-sm text-muted-foreground">{tc('previewStale')}</p>}
        {preview && preview.signature === previewSignature && (
          <div role="status" className="space-y-2 rounded-lg border p-4" data-testid="response-policy-preview-result">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline">HTTP {preview.data.status}</Badge>
              <Badge variant="outline">{preview.data.decision === 'notice_200' ? tc('previewNotice') : preview.data.decision === 'normal_subscription' ? tc('previewNormal') : tc('previewDenied')}</Badge>
            </div>
            <p className="text-sm text-muted-foreground">
              {tc('matchedRule')}: {draft.rules.find(rule => rule.id === preview.data.matched_rule_id)?.name ?? tc('noMatch')} · {tc('previewLanguage')}: {LANGUAGE_LABELS[preview.data.language]}
            </p>
            {previewIsExplicitlyInert(preview.data) && (
              <div className="space-y-2">
                <p className="font-medium">{preview.data.preview_title}</p>
                {preview.data.preview_lines.map((line, index) => <p key={index} className="break-words text-sm">{line}</p>)}
                <p className="text-xs text-muted-foreground">{tc('previewInert')}</p>
              </div>
            )}
          </div>
        )}
      </section>
    </TabsContent>
  )
}

function PolicyRuleCard({ model, rule, index, openMessages }: PanelProps & { rule: ResponseRule; index: number; openMessages: () => void }) {
  const {
    tc, canUpdate, canEdit, draft, reasons, describeReason,
    moveRule, removeRule, updateRule, setEditedReason,
  } = model
        return <section className="min-w-0 space-y-3 rounded-lg border p-4" aria-label={`${tc('ruleLabel')} ${index+1}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-semibold">{tc('ruleLabel')} #{index + 1}</h4>
            <div className="flex flex-wrap gap-2">
              {index > 0 && <Button size="sm" variant="ghost" disabled={!canEdit} onClick={() => moveRule(index, -1)}>{tc('moveUp')}</Button>}
              {index < draft.rules.length - 1 && <Button size="sm" variant="ghost" disabled={!canEdit} onClick={() => moveRule(index, 1)}>{tc('moveDown')}</Button>}
              {canUpdate && <Button size="sm" variant="outline" disabled={!canEdit} onClick={() => removeRule(rule.id)}>{tc('remove')}</Button>}
            </div>
          </div>
          <label className="block space-y-1 text-sm"><span>{tc('name')}</span><Input aria-label={`${tc('name')} ${index+1}`} disabled={!canEdit} value={rule.name} maxLength={80} onChange={e=>updateRule(index,{name:e.target.value})} /></label>
          <div className="grid gap-3 sm:grid-cols-[minmax(8rem,12rem)_minmax(0,1fr)]">
            <label className="block space-y-1 text-sm"><span>{tc('matchType')}</span><select className="bg-background h-10 w-full rounded-md border px-3" disabled={!canEdit} value={rule.ua_match} onChange={e=>updateRule(index,{ua_match:e.target.value as ResponseRule['ua_match']})}><option value="contains">{tc('contains')}</option><option value="prefix">{tc('prefix')}</option><option value="exact">{tc('exact')}</option></select></label>
            <label className="block space-y-1 text-sm"><span>{tc('uaLabel')}</span><Input aria-label={`User-Agent ${index+1}`} disabled={!canEdit} value={rule.ua_value} maxLength={128} placeholder="Happ / 2.0" onChange={e=>updateRule(index,{ua_value:e.target.value})} /></label>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1 text-sm"><span>{tc('reasonLabel')}</span><select aria-label={`${tc('reasonLabel')} ${index+1}`} className="bg-background h-10 w-full rounded-md border px-3" disabled={!canEdit} value={rule.reason} onChange={e=>updateRule(index,{reason:e.target.value as PolicyReason})}>{reasons.map(reason=><option key={reason} value={reason}>{describeReason(reason)}</option>)}</select></label>
            <label className="block space-y-1 text-sm"><span>{tc('responseLabel')}</span><select aria-label={`${tc('responseLabel')} ${index+1}`} className="bg-background h-10 w-full rounded-md border px-3" disabled={!canEdit} value={rule.mode} onChange={e=>updateRule(index,{mode:e.target.value as ResponseRule['mode']})}><option value="http_error">{tc('httpError')}</option><option value="notice_200">{tc('notice200')}</option></select></label>
          </div>
          {rule.reason==='client_blocked' && <p className="text-xs text-muted-foreground">{tc('blockedNote')}</p>}
          {rule.mode==='notice_200' && <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed p-3 text-xs"><p className="max-w-xl text-muted-foreground">{tc('noticeHelp')}</p><Button type="button" size="sm" variant="outline" onClick={()=>{setEditedReason(rule.reason);openMessages()}}>{tc('editMessages')}</Button></div>}
        </section>
}
