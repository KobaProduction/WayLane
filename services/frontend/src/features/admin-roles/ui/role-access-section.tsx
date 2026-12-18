import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, ChevronsUpDown, Minus, Search, X } from 'lucide-react'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { CatalogReadFailure } from '@/shared/ui/catalog-read-failure'
import { FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/popover'
import { ScrollArea } from '@/shared/ui/scroll-area'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { cn } from '@/shared/lib/utils'
import type { AdminRoleForm } from '../model/admin-role-form'
import type { RoleAccessLookup, RoleAccessOption } from '../model/use-role-access-options'
import { RoleToggleField } from './role-toggle-field'

type AccessCopy = { label: string; description: string; emptyText: string }

export function AccessSection({ form, groups, templates, readOnly }: {
  form: AdminRoleForm; groups: RoleAccessLookup; templates: RoleAccessLookup; readOnly: boolean
}) {
  const { t } = useTranslation()
  return (
    <div className="space-y-4">
      <fieldset disabled={readOnly}>
        <RoleToggleField form={form} name="access.require_template"
          title={t('adminRoles.requireTemplateTitle')}
          description={t('adminRoles.requireTemplateDescription')} />
      </fieldset>
      <RoleAccessControl form={form} fieldName="access.allowed_template_ids" lookup={templates} readOnly={readOnly}
        label={t('adminRoles.allowedTemplates')} description={t('adminRoles.allowedTemplatesDescription')} emptyText={t('adminRoles.noTemplates')} />
      <RoleAccessControl form={form} fieldName="access.allowed_group_ids" lookup={groups} readOnly={readOnly}
        label={t('adminRoles.allowedGroups')} description={t('adminRoles.allowedGroupsDescription')} emptyText={t('adminRoles.noGroups')} />
    </div>
  )
}

function RoleAccessControl({ form, fieldName, ...props }: AccessCopy & {
  form: AdminRoleForm; fieldName: 'access.allowed_group_ids' | 'access.allowed_template_ids'; lookup: RoleAccessLookup; readOnly: boolean
}) {
  return <FormField control={form.control} name={fieldName}
    render={({ field }) => <IdMultiSelect {...props} value={field.value ?? []} onChange={ids => field.onChange(ids.length ? ids : null)} />} />
}

type AccessBinding = { value: number[]; onChange: (ids: number[]) => void }
type IdMultiSelectProps = AccessCopy & AccessBinding & { lookup: RoleAccessLookup; readOnly: boolean }

function useIdSelection(options: RoleAccessOption[], { value, onChange }: AccessBinding) {
  const [search, setSearch] = useState('')
  const selected = useMemo(() => new Set(value), [value])
  const optionMap = useMemo(() => new Map(options.map(option => [option.id, option] as const)), [options])
  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase()
    return query ? options.filter(option => option.name.toLowerCase().includes(query)) : options
  }, [options, search])
  const remove = (id: number) => onChange(value.filter(item => item !== id))
  const toggle = (id: number) => selected.has(id) ? remove(id) : onChange([...value, id])
  const all = filtered.length > 0 && filtered.every(option => selected.has(option.id))
  const any = filtered.some(option => selected.has(option.id))
  const toggleAll = () => applyFilteredSelection(value, filtered, selected, all, onChange)
  return { search, setSearch, selected, optionMap, filtered, remove, toggle, all, any, toggleAll }
}

function applyFilteredSelection(value: number[], options: RoleAccessOption[], selected: Set<number>, all: boolean, update: AccessBinding['onChange']) {
  if (all) {
    const filteredIds = new Set(options.map(option => option.id))
    update(value.filter(id => !filteredIds.has(id)))
    return
  }
  update([...value, ...options.filter(option => !selected.has(option.id)).map(option => option.id)])
}

type SelectionModel = ReturnType<typeof useIdSelection>

function IdMultiSelect({ label, description, emptyText, lookup, value, onChange, readOnly }: IdMultiSelectProps) {
  const { t } = useTranslation()
  const selection = useIdSelection(lookup.options, { value, onChange })
  const { state } = lookup
  return (
    <FormItem>
      <FormLabel>{label}</FormLabel>
      <p className="text-muted-foreground text-xs">{description}</p>
      {state === 'loading' && <p role="status" className="text-muted-foreground text-sm">{t('loading')}</p>}
      {state === 'error' && <CatalogReadFailure retry={lookup.retry} busy={lookup.busy} />}
      {state === 'ready' && !readOnly && <IdSelectionPopover label={label} emptyText={emptyText} selection={selection} hasOptions={lookup.options.length > 0} />}
      {state === 'ready' && readOnly && value.length === 0 && <p className="text-muted-foreground text-sm">{t('adminRoles.allowAll')}</p>}
      <IdSelectionBadges value={value} selection={selection} editable={state === 'ready' && !readOnly} />
      <FormMessage />
    </FormItem>
  )
}

function IdSelectionPopover({ label, emptyText, selection, hasOptions }: {
  label: string; emptyText: string; selection: SelectionModel; hasOptions: boolean
}) {
  const { t } = useTranslation()
  const dir = useDirDetection()
  const { selected } = selection
  const labelText = selected.size ? t('adminRoles.accessSelected', { count: selected.size }) : t('adminRoles.allowAll')
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" aria-label={label} variant="outline" className="h-auto min-h-[40px] w-full justify-between p-2">
          <span>{labelText}</span>
          <ChevronsUpDown aria-hidden="true" className="ms-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(90vw,28rem)] p-2" aria-label={label} align={dir === 'rtl' ? 'end' : 'start'}
        onWheelCapture={event => event.stopPropagation()} onTouchMoveCapture={event => event.stopPropagation()}>
        <IdSelectionChoices selection={selection} emptyText={emptyText} hasOptions={hasOptions} />
      </PopoverContent>
    </Popover>
  )
}

function IdSelectionChoices({ selection, emptyText, hasOptions }: { selection: SelectionModel; emptyText: string; hasOptions: boolean }) {
  const { t } = useTranslation()
  const { search, setSearch, all, any, toggleAll, filtered, selected, toggle } = selection
  return (
    <div className="space-y-2">
      <div className="relative">
        <Search aria-hidden="true" className="text-muted-foreground absolute start-2 top-2.5 h-4 w-4" />
        <Input aria-label={t('search')} value={search} onChange={event => setSearch(event.target.value)} placeholder={t('search')} className="ps-8" />
      </div>
      {(hasOptions && filtered.length > 0) && <Button type="button" variant="ghost" size="sm" onClick={toggleAll}
        aria-pressed={all ? true : any ? 'mixed' : false} className="w-full justify-start text-xs">
        <SelectionCheckbox checked={all ? true : any ? 'indeterminate' : false} className="me-2 h-3.5 w-3.5" />
        {all ? t('deselectAll') : t('selectAll')}
      </Button>}
      <ScrollArea className="bg-muted/20 h-[min(45dvh,14rem)] overscroll-contain rounded-md border">
        <div className="space-y-1 p-1">
          {filtered.length === 0 ? <p className="text-muted-foreground px-2 py-3 text-xs">{hasOptions ? t('noResults') : emptyText}</p> :
            filtered.map(option => <IdSelectionOption key={option.id} option={option} checked={selected.has(option.id)} toggle={toggle} />)}
        </div>
      </ScrollArea>
    </div>
  )
}

function IdSelectionOption({ option, checked, toggle }: { option: RoleAccessOption; checked: boolean; toggle: (id: number) => void }) {
  return (
    <button type="button" aria-pressed={checked} onClick={() => toggle(option.id)}
      className={cn('hover:bg-accent flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-start text-sm', checked && 'bg-accent/60')}>
      <SelectionCheckbox checked={checked} className="h-3.5 w-3.5" />
      <span className="min-w-0 truncate">{option.name}</span>
    </button>
  )
}

function IdSelectionBadges({ value, selection, editable }: { value: number[]; selection: SelectionModel; editable: boolean }) {
  const { t } = useTranslation()
  return value.length > 0 && <div className="flex flex-wrap gap-1.5">
    {value.map(id => {
      const name = selection.optionMap.get(id)?.name ?? `#${id}`
      return <Badge key={id} variant="secondary" className="flex items-center gap-1">
        <span className="max-w-40 truncate">{name}</span>
        {editable && <button type="button" aria-label={t('adminRoles.removeAccessOption', { name })}
          className="hover:text-destructive rounded-sm focus-visible:outline focus-visible:outline-2" onClick={() => selection.remove(id)}>
          <X className="h-3 w-3" aria-hidden="true" />
        </button>}
      </Badge>
    })}
  </div>
}

function SelectionCheckbox({ checked, className }: { checked: boolean | 'indeterminate'; className?: string }) {
  return (
    <span aria-hidden="true" className={cn('border-primary text-primary-foreground pointer-events-none inline-flex shrink-0 items-center justify-center rounded-sm border', checked && 'bg-primary', className)}>
      {checked === 'indeterminate' ? <Minus className="h-3 w-3 stroke-current" /> : checked ? <Check className="h-3 w-3 stroke-current" /> : null}
    </span>
  )
}
