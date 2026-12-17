
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/shared/ui/accordion'
import { Button } from '@/shared/ui/button'
import { Form, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { XrayParityFormControl, transportParityFieldLabel } from '../shared/xray-parity-form-control'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'
import { ValidationSummary } from '../shared/validation-summary'
import { inferParityFieldMode } from '../../lib/xray-parity-value'
import type { XrayRoutingEditor } from '../../model/use-xray-routing-editor'
import { useTranslation } from 'react-i18next'
import { cn } from '@/shared/lib/utils'
import { ArrowRightFromLine, Filter, Info, Pencil, Plus, Settings2, Tag } from 'lucide-react'

type RoutingPart = { editor: XrayRoutingEditor }

function RoutingField({ editor, jsonKey, colSpan }: RoutingPart & { jsonKey: string; colSpan?: 'full' }) {
  const { t } = useTranslation()
  const def = editor.routingCaps.fieldDefinitions[jsonKey]
  if (!def) return null
  const isJsonMode = inferParityFieldMode(def) === 'json'
  return (
    <FormField
      control={editor.form.control}
      name={jsonKey}
      render={({ field }) => (
        <FormItem className={cn('min-w-0', (isJsonMode || colSpan === 'full') && 'sm:col-span-2')}>
          <FormLabel className="text-xs font-medium">{transportParityFieldLabel(def, t)}</FormLabel>
          <XrayParityFormControl
            field={def}
            value={field.value ?? ''}
            profileTagOptions={editor.profileTagOptions}
            onChange={value => {
              field.onChange(value)
              editor.onFieldChange(jsonKey, def, value)
            }}
          />
          <FormMessage />
        </FormItem>
      )}
    />
  )
}

function RoutingActions({ editor }: RoutingPart) {
  const { t } = useTranslation()
  const sectionKeys = editor.sectionedFields.get('routing-action') ?? []
  if (sectionKeys.length === 0) return null
  return (
    <AccordionItem value="routing-action" className="rounded-sm border px-4 [&_[data-state=closed]]:no-underline [&_[data-state=open]]:no-underline">
      <AccordionTrigger>
        <div className="flex items-center gap-2">
          <ArrowRightFromLine className="text-muted-foreground h-4 w-4 shrink-0" />
          <span>{t('coreEditor.routing.sectionRoutingAction', { defaultValue: 'Routing Action' })}</span>
        </div>
      </AccordionTrigger>
      <AccordionContent className="px-2 pb-4">
        <div className="bg-muted/30 text-muted-foreground mb-4 flex items-start gap-2 rounded-md border px-3 py-2.5 text-xs">
          <Info className="text-foreground/70 mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            {t('coreEditor.topology.chooseOneTarget', {
              defaultValue: 'Выберите одну цель: outbound или балансировщик. При выборе другой цели предыдущая будет очищена.',
            })}
          </span>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">{sectionKeys.map(k => <RoutingField key={k} editor={editor} jsonKey={k} />)}</div>
        {editor.rule?.outboundTag && editor.rule?.balancerTag && <p role="status" className="mt-3 text-xs text-destructive">
          {t('coreEditor.topology.outboundWins', { defaultValue: 'Задан outboundTag; balancerTag игнорируется Xray.' })}
        </p>}
      </AccordionContent>
    </AccordionItem>
  )
}

function RoutingConditions({ editor }: RoutingPart) {
  const { t } = useTranslation()
  const sectionKeys = editor.sectionedFields.get('match-conditions') ?? []
  if (sectionKeys.length === 0) return null
  return (
    <AccordionItem value="match-conditions" className="rounded-sm border px-4 [&_[data-state=closed]]:no-underline [&_[data-state=open]]:no-underline">
      <AccordionTrigger>
        <div className="flex items-center gap-2">
          <Filter className="text-muted-foreground h-4 w-4 shrink-0" />
          <span>{t('coreEditor.routing.sectionMatchConditions', { defaultValue: 'Match Conditions' })}</span>
        </div>
      </AccordionTrigger>
      <AccordionContent className="px-2 pb-4">
        <div className="text-muted-foreground mb-3 text-xs">
          {t('coreEditor.routing.matchConditionsHint', {
            defaultValue: 'All specified conditions must be satisfied for this rule to apply.',
          })}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {sectionKeys.map((k, idx) => {
            // Force the trailing field of an odd-count grid to span both columns.
            const isLastSolo = idx === sectionKeys.length - 1 && sectionKeys.length % 2 === 1
            return <RoutingField key={k} editor={editor} jsonKey={k} colSpan={isLastSolo ? 'full' : undefined} />
          })}
        </div>
      </AccordionContent>
    </AccordionItem>
  )
}

function RoutingAdvanced({ editor }: RoutingPart) {
  const { t } = useTranslation()
  const sectionKeys = editor.sectionedFields.get('advanced') ?? []
  if (sectionKeys.length === 0) return null
  return (
    <AccordionItem value="advanced" className="rounded-sm border px-4 [&_[data-state=closed]]:no-underline [&_[data-state=open]]:no-underline">
      <AccordionTrigger>
        <div className="flex items-center gap-2">
          <Settings2 className="text-muted-foreground h-4 w-4 shrink-0" />
          <span>{t('coreEditor.routing.sectionAdvanced', { defaultValue: 'Advanced' })}</span>
        </div>
      </AccordionTrigger>
      <AccordionContent className="px-2 pb-4">
        <div className="grid gap-4">{sectionKeys.map(k => <RoutingField key={k} editor={editor} jsonKey={k} colSpan="full" />)}</div>
      </AccordionContent>
    </AccordionItem>
  )
}

function RoutingIdentification({ editor }: RoutingPart) {
  const { t } = useTranslation()
  const sectionKeys = editor.sectionedFields.get('identification') ?? []
  if (sectionKeys.length === 0) return null
  return (
    <AccordionItem value="identification" className="rounded-sm border px-4 [&_[data-state=closed]]:no-underline [&_[data-state=open]]:no-underline">
      <AccordionTrigger>
        <div className="flex items-center gap-2">
          <Tag className="text-muted-foreground h-4 w-4 shrink-0" />
          <span>{t('coreEditor.routing.sectionIdentification', { defaultValue: 'Identification' })}</span>
        </div>
      </AccordionTrigger>
      <AccordionContent className="px-2 pb-4">
        <div className="text-muted-foreground mb-3 text-xs">
          {t('coreEditor.routing.identificationHint', {
            defaultValue: 'Optional label for debugging. When set, matched rules are logged at Info level.',
          })}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">{sectionKeys.map(k => <RoutingField key={k} editor={editor} jsonKey={k} colSpan="full" />)}</div>
      </AccordionContent>
    </AccordionItem>
  )
}

function RoutingRuleFields({ editor }: RoutingPart) {
  const { rule, form, ruleDialogIssues, defaultOpenAccordion } = editor
  if (!rule) return null
  return (
    <Form {...form}>
      <form className="pb-2" onSubmit={e => e.preventDefault()}>
        {ruleDialogIssues.length > 0 ? <ValidationSummary className="mb-4" items={ruleDialogIssues.map(issue => ({ source: 'xray' as const, issue }))} /> : null}
        <Accordion type="single" collapsible defaultValue={defaultOpenAccordion} className="!mt-0 flex w-full flex-col gap-y-4">
          <RoutingActions editor={editor} />
          <RoutingConditions editor={editor} />
          <RoutingAdvanced editor={editor} />
          <RoutingIdentification editor={editor} />
        </Accordion>
      </form>
    </Form>
  )
}

export function XrayRoutingRuleDialog({ editor }: RoutingPart) {
  const { t } = useTranslation()
  const { dialogMode, selected, detailOpen, onDetailOpenChange, draftRule, rule,
    initialDraftRef, editOriginalRule, commitAddRule, commitEditRule } = editor
  return (
    <CoreEditorFormDialog
      persistValidationPathPrefix={dialogMode === 'edit' ? `/routing/rules/${selected}` : undefined}
      isDialogOpen={detailOpen}
      onOpenChange={onDetailOpenChange}
      initialData={dialogMode === 'add' ? initialDraftRef.current : editOriginalRule}
      getCurrentData={() => draftRule ?? rule}
      discardTitle={dialogMode === 'add' ? t('coreEditor.routing.discardDraftTitle', { defaultValue: 'Discard new rule?' }) : t('coreEditor.routing.discardEditTitle', { defaultValue: 'Discard changes?' })}
      discardDescription={dialogMode === 'add' ? t('coreEditor.routing.discardDraftDescription', { defaultValue: 'This rule is not in the list yet. Closing without adding will discard your changes.' }) : t('coreEditor.routing.discardDraftDescription', { defaultValue: 'Your modifications to this rule will be lost if you close now.' })}
      discardActionLabel={t('coreEditor.routing.discardDraftAction', { defaultValue: 'Discard' })}
      leadingIcon={dialogMode === 'add' ? <Plus className="h-5 w-5 shrink-0" /> : <Pencil className="h-5 w-5 shrink-0" />}
      title={dialogMode === 'add' ? t('coreEditor.routing.dialogTitleAdd', { defaultValue: 'Add routing rule' }) : t('coreEditor.routing.dialogTitleEdit', { defaultValue: 'Edit routing rule' })}
      size="lg"
      footerExtra={
        dialogMode === 'add' && draftRule ? (
          <Button type="button" className="sm:min-w-[88px]" onClick={commitAddRule}>
            {t('coreEditor.routing.addToList', { defaultValue: 'Add to list' })}
          </Button>
        ) : dialogMode === 'edit' && rule ? (
          <Button type="button" className="sm:min-w-[88px]" onClick={commitEditRule}>
            {t('modify')}
          </Button>
        ) : undefined
      }
    >
      <RoutingRuleFields editor={editor} />
    </CoreEditorFormDialog>
  )
}
