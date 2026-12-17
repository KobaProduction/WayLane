
import { StringTagPicker } from '@/shared/ui/string-tag-picker'
import { Button } from '@/shared/ui/button'
import { Form, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Label } from '@/shared/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { XrayParityFormControl } from '../shared/xray-parity-form-control'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'
import { inferParityFieldMode } from '../../lib/xray-parity-value'
import { useTranslation } from 'react-i18next'
import { cn } from '@/shared/lib/utils'
import { Pencil, Plus } from 'lucide-react'
import type { RoutingBalancer, XrayGeneratedFormField } from '@waylane/xray-config-kit'
import { BALANCING_STRATEGY_TYPES, type XrayBalancerEditor } from '../../model/use-xray-balancer-editor'

type BalancerPart = { editor: XrayBalancerEditor }
type BalancerField = BalancerPart & { b: RoutingBalancer }

function BalancerScalarField({ editor, field: def }: BalancerPart & { field: XrayGeneratedFormField }) {
  const { t } = useTranslation()
  const jsonKey = def.json
  const fullRow = inferParityFieldMode(def) === 'json' || jsonKey === 'tag'
  const { form, profileTagOptions, onFieldChange } = editor
  return (
    <FormField
      control={form.control}
      name={jsonKey}
      render={({ field }) => (
        <FormItem className={cn('w-full min-w-0', fullRow && 'sm:col-span-2')}>
          <FormLabel className="text-xs font-medium">{jsonKey === 'tag' ? t('coreEditor.balancer.tag', { defaultValue: 'Tag' }) : def.go || def.json}</FormLabel>
          <XrayParityFormControl
            field={def}
            value={field.value ?? ''}
            profileTagOptions={profileTagOptions}
            onChange={value => {
              field.onChange(value)
              onFieldChange(def, value)
            }}
          />
          <FormMessage />
        </FormItem>
      )}
    />
  )
}

function BalancerSelectorField({ editor, b }: BalancerField) {
  const { t } = useTranslation()
  const { profileTagOptions, patchBalancer, selectorCommitError } = editor
  const selectorFieldLabel = t('coreEditor.balancer.selector', { defaultValue: 'Selector (outbounds)' })
  return (
    <div className="flex min-w-0 flex-col gap-2.5 sm:col-span-2">
      <Label className="text-xs font-medium">{selectorFieldLabel}</Label>
      <StringTagPicker
        mode="multi"
        options={profileTagOptions.outboundTags}
        valueMulti={b.selector ?? []}
        onChangeMulti={next => patchBalancer({ selector: next })}
        emptyHint={t('coreEditor.balancer.selectorEmpty', {
          defaultValue: 'Add outbound tags to participate in this balancer.',
        })}
        placeholder={t('coreEditor.balancer.selectorPlaceholder', {
          defaultValue: 'Select outbound tags…',
        })}
        clearAllLabel={t('coreEditor.balancer.clearSelectors', { defaultValue: 'Clear all' })}
        addButtonLabel={t('coreEditor.balancer.addOutboundTag', { defaultValue: 'Add tag' })}
      />
      <div className="rounded-md border border-dashed px-3 py-2 text-xs" aria-live="polite">
        <p className="font-medium">{t('coreEditor.topology.selectorPreview', { defaultValue: 'Предпросмотр выбора по префиксу тега' })}</p>
        <p className="mt-1 break-words text-muted-foreground">
          {profileTagOptions.outboundTags.filter(tag => (b.selector ?? []).some(prefix => tag.startsWith(prefix))).join(', ') || '—'}
        </p>
        <p className="mt-1 text-muted-foreground">{t('coreEditor.topology.selectorNote', { defaultValue: 'Проверяются только теги текущего Core, не доступность соединений.' })}</p>
      </div>
      {selectorCommitError ? (
        <p className="text-destructive text-sm font-medium" role="alert">
          {selectorCommitError}
        </p>
      ) : null}
    </div>
  )
}

function BalancerFallbackField({ editor, b }: BalancerField) {
  const { t } = useTranslation()
  const { profileTagOptions, patchBalancer } = editor
  const fallbackFieldLabel = t('coreEditor.balancer.fallback', { defaultValue: 'Fallback' })
  return (
    <div className="flex min-w-0 flex-col gap-2.5 sm:col-span-2">
      <Label className="text-xs font-medium">{fallbackFieldLabel}</Label>
      <StringTagPicker
        mode="single"
        options={profileTagOptions.outboundTags}
        valueSingle={b.fallbackTag ?? ''}
        onChangeSingle={next => patchBalancer({ fallbackTag: next.trim() || undefined })}
        placeholder={t('coreEditor.balancer.fallbackPlaceholder', {
          defaultValue: 'Choose fallback outbound…',
        })}
      />
    </div>
  )
}

function BalancerStrategyField({ editor, b }: BalancerField) {
  const { t } = useTranslation()
  const value = b.strategy?.type?.trim() || '__none'
  const customStrategy = value !== '__none' && !BALANCING_STRATEGY_TYPES.some(strategy => strategy === value)
  return (
    <div className="flex min-w-0 flex-col gap-2.5 sm:col-span-2">
      <Label className="text-xs font-medium">{t('coreEditor.balancer.strategy', { defaultValue: 'Strategy' })}</Label>
      <Select value={value} onValueChange={editor.onStrategyChange}>
          <SelectTrigger className="h-10" dir="ltr">
            <SelectValue placeholder={t('coreEditor.balancer.strategyPlaceholder', { defaultValue: 'Strategy' })} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__none">{t('coreEditor.balancer.strategyNone', { defaultValue: 'Default (none)' })}</SelectItem>
            {BALANCING_STRATEGY_TYPES.map(st => (
              <SelectItem key={st} value={st}>
                {st}
              </SelectItem>
            ))}
          {customStrategy && <SelectItem value={value}>
            {value} <span className="text-muted-foreground">({t('coreEditor.balancer.strategyFromConfig', { defaultValue: 'from config' })})</span>
          </SelectItem>}
        </SelectContent>
      </Select>
    </div>
  )
}

function BalancerFields({ editor }: BalancerPart) {
  const { balancer: b, form, dialogScalarBalancerFields } = editor
  if (!b) return null
  return (
    <Form {...form}>
      <form className="flex flex-col gap-4 pb-6" onSubmit={event => event.preventDefault()}>
        <div className="grid gap-4 sm:grid-cols-2">
          {dialogScalarBalancerFields.map(field => <BalancerScalarField key={field.json} editor={editor} field={field} />)}
          <BalancerSelectorField editor={editor} b={b} />
          <BalancerFallbackField editor={editor} b={b} />
          <BalancerStrategyField editor={editor} b={b} />
        </div>
      </form>
    </Form>
  )
}

export function XrayBalancerDialog({ editor }: BalancerPart) {
  const { t } = useTranslation()
  const { balancer: b, dialogMode, selected, detailOpen, handleDetailOpenChange, draftBalancer,
    initialDraftRef, editOriginalBalancer, commitAddBalancer, commitEditBalancer } = editor
  return (
    <CoreEditorFormDialog
      persistValidationPathPrefix={dialogMode === 'edit' ? `/routing/balancers/${selected}` : undefined}
      isDialogOpen={detailOpen}
      onOpenChange={handleDetailOpenChange}
      initialData={dialogMode === 'add' ? initialDraftRef.current : editOriginalBalancer}
      getCurrentData={() => draftBalancer ?? b}
      discardTitle={dialogMode === 'add' ? t('coreEditor.balancer.discardDraftTitle', { defaultValue: 'Discard new balancer?' }) : t('coreEditor.balancer.discardDraftTitle', { defaultValue: 'Discard changes?' })}
      discardDescription={dialogMode === 'add' ? t('coreEditor.balancer.discardDraftDescription', { defaultValue: 'This balancer is not in the list yet. Closing without adding will discard your changes.' }) : t('coreEditor.balancer.discardDraftDescription', { defaultValue: 'Your modifications to this balancer will be lost if you close now.' })}
      discardActionLabel={t('coreEditor.balancer.discardDraftAction', { defaultValue: 'Discard' })}
      leadingIcon={dialogMode === 'add' ? <Plus className="h-5 w-5 shrink-0" /> : <Pencil className="h-5 w-5 shrink-0" />}
      title={dialogMode === 'add' ? t('coreEditor.balancer.dialogTitleAdd', { defaultValue: 'Add balancer' }) : t('coreEditor.balancer.dialogTitleEdit', { defaultValue: 'Edit balancer' })}
      size="md"
      footerExtra={
        dialogMode === 'add' && draftBalancer ? (
          <Button type="button" className="sm:min-w-[88px]" onClick={commitAddBalancer}>
            {t('coreEditor.balancer.addToList', { defaultValue: 'Add to list' })}
          </Button>
        ) : dialogMode === 'edit' && b ? (
          <Button type="button" className="sm:min-w-[88px]" onClick={commitEditBalancer}>
            {t('modify')}
          </Button>
        ) : undefined
      }
    >
      <BalancerFields editor={editor} />
    </CoreEditorFormDialog>
  )
}
