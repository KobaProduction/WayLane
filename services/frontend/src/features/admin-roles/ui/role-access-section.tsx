import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, ChevronsUpDown, Minus, Search, X } from 'lucide-react'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/popover'
import { ScrollArea } from '@/shared/ui/scroll-area'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { cn } from '@/shared/lib/utils'
import type { AdminRoleForm } from '../model/admin-role-form'
import { RoleToggleField } from './role-toggle-field'

export function AccessSection({
  form,
  groupsOptions,
  templatesOptions,
  isLoading,
}: {
  form: AdminRoleForm
  groupsOptions: Array<{ id: number; name: string }>
  templatesOptions: Array<{ id: number; name: string }>
  isLoading: boolean
}) {
  const { t } = useTranslation()

  return (
    <div className="space-y-4">
      <RoleToggleField
        form={form}
        name="access.require_template"
        title={t('adminRoles.requireTemplateTitle', { defaultValue: 'Require template' })}
        description={t('adminRoles.requireTemplateDescription', { defaultValue: 'Require administrators with this role to create or modify subscriptions only from a template.' })}
      />

      <FormField
        control={form.control}
        name="access.allowed_template_ids"
        render={({ field }) => (
          <IdMultiSelect
            label={t('adminRoles.allowedTemplates', { defaultValue: 'Allowed templates' })}
            description={t('adminRoles.allowedTemplatesDescription', { defaultValue: 'Restrict templates this role can use. Leave empty to allow all.' })}
            emptyText={t('adminRoles.noTemplates', { defaultValue: 'No templates available' })}
            options={templatesOptions}
            value={field.value || []}
            onChange={ids => field.onChange(ids.length ? ids : null)}
            isLoading={isLoading}
          />
        )}
      />

      <FormField
        control={form.control}
        name="access.allowed_group_ids"
        render={({ field }) => (
          <IdMultiSelect
            label={t('adminRoles.allowedGroups', { defaultValue: 'Allowed groups' })}
            description={t('adminRoles.allowedGroupsDescription', { defaultValue: 'Restrict the subscription groups this role can manage. Leave empty to allow all groups.' })}
            emptyText={t('adminRoles.noGroups', { defaultValue: 'No groups available' })}
            options={groupsOptions}
            value={field.value || []}
            onChange={ids => field.onChange(ids.length ? ids : null)}
            isLoading={isLoading}
          />
        )}
      />
    </div>
  )
}

interface IdMultiSelectProps {
  label: string
  description?: string
  emptyText: string
  options: Array<{ id: number; name: string }>
  value: number[]
  onChange: (ids: number[]) => void
  isLoading?: boolean
}

function IdMultiSelect({ label, description, emptyText, options, value, onChange, isLoading }: IdMultiSelectProps) {
  const { t } = useTranslation()
  const dir = useDirDetection()
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const selected = useMemo(() => new Set(value), [value])
  const optionMap = useMemo(() => new Map(options.map(option => [option.id, option] as const)), [options])

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase()
    if (!query) return options
    return options.filter(option => option.name.toLowerCase().includes(query))
  }, [options, search])

  const toggle = (id: number) => {
    if (selected.has(id)) onChange(value.filter(item => item !== id))
    else onChange([...value, id])
  }

  const allFilteredSelected = filtered.length > 0 && filtered.every(option => selected.has(option.id))
  const anyFilteredSelected = filtered.some(option => selected.has(option.id))

  const handleToggleAll = () => {
    if (allFilteredSelected) {
      const filteredIds = new Set(filtered.map(option => option.id))
      onChange(value.filter(id => !filteredIds.has(id)))
      return
    }
    const next = [...value]
    for (const option of filtered) {
      if (!selected.has(option.id)) next.push(option.id)
    }
    onChange(next)
  }

  return (
    <FormItem>
      <FormLabel>{label}</FormLabel>
      {description && <p className="text-muted-foreground text-xs">{description}</p>}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" role="combobox" className="h-auto min-h-[40px] w-full justify-between p-2" disabled={isLoading}>
            <IdSelectionBadges value={value} optionMap={optionMap} isLoading={isLoading} onChange={onChange} />
            <ChevronsUpDown className="ms-2 h-4 w-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          className="w-[min(90vw,28rem)] p-2"
          align={dir === 'rtl' ? 'end' : 'start'}
          onWheelCapture={event => event.stopPropagation()}
          onTouchMoveCapture={event => event.stopPropagation()}
        >
          <div className="space-y-2">
            <div className="relative">
              <Search className="text-muted-foreground absolute top-2.5 left-2 h-4 w-4" />
              <Input value={search} onChange={event => setSearch(event.target.value)} placeholder={t('search', { defaultValue: 'Search' })} className="pl-8" />
            </div>
            {options.length > 0 && (
              <Button type="button" variant="ghost" size="sm" onClick={handleToggleAll} className="w-full justify-start text-xs">
                <SelectionCheckbox checked={allFilteredSelected ? true : anyFilteredSelected ? 'indeterminate' : false} className="me-2 h-3.5 w-3.5" />
                {allFilteredSelected ? t('deselectAll', { defaultValue: 'Deselect all' }) : t('selectAll', { defaultValue: 'Select all' })}
              </Button>
            )}
            <IdSelectionChoices filtered={filtered} optionsEmpty={options.length === 0} selected={selected}
              isLoading={isLoading} emptyText={emptyText} toggle={toggle} />
          </div>
        </PopoverContent>
      </Popover>
      <FormMessage />
    </FormItem>
  )
}

function IdSelectionBadges({ value, optionMap, isLoading, onChange }: {
  value: number[]; optionMap: Map<number, IdMultiSelectProps['options'][number]>
  isLoading?: boolean; onChange: IdMultiSelectProps['onChange']
}) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-1 flex-wrap gap-1.5">
      {value.length === 0 ? (
        <span className="text-muted-foreground text-sm">{isLoading ? t('loading', { defaultValue: 'Loading...' }) : t('adminRoles.allowAll', { defaultValue: 'Allow all' })}</span>
      ) : (
        value.map(id => {
          const option = optionMap.get(id)
          return (
            <Badge key={id} variant="secondary" className="flex items-center gap-1">
              <span className="max-w-40 truncate">{option?.name || `#${id}`}</span>
              <X
                className="hover:text-destructive h-3 w-3 cursor-pointer"
                onClick={event => {
                  event.stopPropagation()
                  onChange(value.filter(item => item !== id))
                }}
              />
            </Badge>
          )
        })
      )}
    </div>
  )
}

function IdSelectionChoices({ filtered, optionsEmpty, selected, isLoading, emptyText, toggle }: {
  filtered: IdMultiSelectProps['options']; optionsEmpty: boolean; selected: Set<number>
  isLoading?: boolean; emptyText: string; toggle: (id: number) => void
}) {
  const { t } = useTranslation()
  return (
    <ScrollArea className="bg-muted/20 h-[min(45dvh,14rem)] overscroll-contain rounded-md border">
      <div className="space-y-1 p-1">
        {isLoading ? (
          <div className="text-muted-foreground px-2 py-3 text-xs">{t('loading', { defaultValue: 'Loading...' })}</div>
        ) : filtered.length === 0 ? (
          <div className="text-muted-foreground px-2 py-3 text-xs">{optionsEmpty ? emptyText : t('noResults', { defaultValue: 'No results' })}</div>
        ) : (
          filtered.map(option => {
            const isSelected = selected.has(option.id)
            return (
              <button
                type="button"
                key={option.id}
                onClick={() => toggle(option.id)}
                className={cn('hover:bg-accent flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm', isSelected && 'bg-accent/60')}
              >
                <SelectionCheckbox checked={isSelected} className="h-3.5 w-3.5" />
                <span className="min-w-0 truncate">{option.name}</span>
              </button>
            )
          })
        )}
      </div>
    </ScrollArea>
  )
}

function SelectionCheckbox({ checked, className }: { checked: boolean | 'indeterminate'; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn('border-primary text-primary-foreground pointer-events-none inline-flex shrink-0 items-center justify-center rounded-sm border', checked && 'bg-primary', className)}
    >
      {checked === 'indeterminate' ? <Minus className="h-3 w-3 stroke-current" /> : checked ? <Check className="h-3 w-3 stroke-current" /> : null}
    </span>
  )
}
