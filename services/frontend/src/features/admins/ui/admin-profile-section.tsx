import { IdCard, Plus, Trash2 } from 'lucide-react'
import { useWatch, type UseFormReturn } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { AccordionContent, AccordionItem, AccordionTrigger } from '@/shared/ui/accordion'
import { Button } from '@/shared/ui/button'
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { Textarea } from '@/shared/ui/textarea'
import { builtInVariableKeys, CustomVariablesPopover, normalizeCustomVariableKey, VariablesPopover } from '@/entities/subscription'
import type { AdminFormValuesInput } from '../model/admin-form'

const builtInKeys = new Set<string>(builtInVariableKeys)
const nextCustomVariableKey = (variables: NonNullable<AdminFormValuesInput['custom_variables']>) => {
  let index = variables.length + 1
  let key = `CUSTOM_${index}`
  const usedKeys = new Set(variables.map(variable => variable.key))
  while (usedKeys.has(key)) {
    index += 1
    key = `CUSTOM_${index}`
  }
  return key
}

type AdminVariables = NonNullable<AdminFormValuesInput['custom_variables']>
type AdminVariable = AdminVariables[number]

function AdminCustomVariableRow({ variable, all, index, update, remove }: {
  variable: AdminVariable; all: AdminVariables; index: number
  update: (index: number, patch: Partial<AdminVariable>) => void
  remove: (index: number) => void
}) {
  const { t } = useTranslation()
  const duplicate = !!variable.key && all.some((candidate, candidateIndex) => candidateIndex !== index && candidate.key === variable.key)
  const conflictsWithBuiltIn = !!variable.key && builtInKeys.has(variable.key)
  const hasKeyError = duplicate || conflictsWithBuiltIn
  return (
    <div className="bg-card/50 space-y-2 rounded-lg border p-3">
      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="min-w-0 flex-1 space-y-1">
          <Input
            value={variable.key}
            onChange={event => update(index, { key: normalizeCustomVariableKey(event.target.value) })}
            placeholder="CUSTOM_HOST"
            className="font-mono text-xs"
            aria-invalid={hasKeyError}
          />
          {hasKeyError ? (
            <p className="text-destructive text-xs">
              {duplicate
                ? t('admins.customVariables.duplicateKey', { defaultValue: 'Duplicate custom variable key.' })
                : t('admins.customVariables.builtinConflict', { defaultValue: 'This key is reserved for a built-in variable.' })}
            </p>
          ) : null}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="text-destructive hover:bg-destructive/10 h-8 w-8 shrink-0"
          onClick={() => remove(index)}
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>
      <Textarea
        value={variable.value}
        onChange={event => update(index, { value: event.target.value })}
        placeholder="{SUBSCRIPTION_UUID}.example.com"
        className="min-h-[60px] resize-none font-mono text-xs"
        rows={2}
      />
    </div>
  )

}

function AdminCustomVariablesEditor({ form, customVariables, typedCustomVariables }: {
  form: UseFormReturn<AdminFormValuesInput>; customVariables: AdminVariables
  typedCustomVariables: { key: string; value?: string }[]
}) {
  const { t } = useTranslation()
  const setCustomVariables = (variables: NonNullable<AdminFormValuesInput['custom_variables']>) => {
    form.setValue('custom_variables', variables, {
      shouldDirty: true,
      shouldTouch: true,
      shouldValidate: true,
    })
  }

  const addCustomVariable = () => {
    setCustomVariables([...customVariables, { key: nextCustomVariableKey(customVariables), value: '' }])
  }

  const updateCustomVariable = (index: number, patch: Partial<NonNullable<AdminFormValuesInput['custom_variables']>[number]>) => {
    setCustomVariables(customVariables.map((variable, variableIndex) => (variableIndex === index ? { ...variable, ...patch } : variable)))
  }

  const removeCustomVariable = (index: number) => {
    setCustomVariables(customVariables.filter((_, variableIndex) => variableIndex !== index))
  }

  return (
    <div className="space-y-3 sm:col-span-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center gap-1.5">
            <FormLabel>{t('admins.customVariables.title', { defaultValue: 'Custom Variables' })}</FormLabel>
            <CustomVariablesPopover customVariables={typedCustomVariables} />
          </div>
          <p className="text-muted-foreground text-xs">
            {t('admins.customVariables.description', {
              defaultValue: 'Override global custom variables for users owned by this admin.',
            })}
          </p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={addCustomVariable}>
          <Plus className="mr-1.5 h-3.5 w-3.5" />
          {t('admins.customVariables.addVariable', { defaultValue: 'Add Variable' })}
        </Button>
      </div>
      <div className="space-y-2">
        {customVariables.length > 0 ? (
          customVariables.map((variable, index) => <AdminCustomVariableRow
            key={`admin-custom-variable-${index}`} index={index} variable={variable} all={customVariables}
            update={updateCustomVariable} remove={removeCustomVariable}
          />)
        ) : (
          <div className="border-border/70 rounded-lg border border-dashed px-4 py-6 text-center">
            <p className="text-muted-foreground text-sm">{t('admins.customVariables.empty', { defaultValue: 'No custom variables configured.' })}</p>
          </div>
        )}
      </div>
    </div>
  )
}

export function AdminProfileSection({ form }: { form: UseFormReturn<AdminFormValuesInput> }) {
  const { t } = useTranslation()
  const customVariables = useWatch({ control: form.control, name: 'custom_variables' }) || []
  const typedCustomVariables = customVariables.filter((v): v is { key: string; value?: string } => v.key !== undefined)


  return (
    <AccordionItem className="rounded-md border px-4 [&_[data-state=closed]]:no-underline [&_[data-state=open]]:no-underline" value="profile">
      <AccordionTrigger>
        <div className="flex items-center gap-2">
          <IdCard className="h-4 w-4" />
          <span>{t('admins.profileSection', { defaultValue: 'Profile & contact' })}</span>
        </div>
      </AccordionTrigger>
      <AccordionContent className="px-1 pt-1">
        <div className="grid grid-cols-1 gap-4 pb-2 sm:grid-cols-2">
          <FormField
            control={form.control}
            name="support_url"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t('admins.supportUrl')}</FormLabel>
                <FormControl>
                  <Input placeholder={t('admins.supportUrl')} autoComplete="off" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="profile_title"
            render={({ field }) => (
              <FormItem>
                <div className="flex items-center gap-2">
                  <FormLabel>{t('admins.profile')}</FormLabel>
                  <VariablesPopover customVariables={typedCustomVariables} />
                </div>
                <FormControl>
                  <Input placeholder={t('admins.profile')} autoComplete="off" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="sub_domain"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t('admins.subDomain')}</FormLabel>
                <FormControl>
                  <Input placeholder={t('admins.subDomain')} autoComplete="off" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="sub_template"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t('admins.subTemplate')}</FormLabel>
                <FormControl>
                  <Input placeholder={t('admins.subTemplate')} autoComplete="off" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="note"
            render={({ field }) => (
              <FormItem className="sm:col-span-2">
                <FormLabel>{t('fields.note')}</FormLabel>
                <FormControl>
                  <Textarea placeholder={t('fields.note')} rows={3} autoComplete="off" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <AdminCustomVariablesEditor form={form} customVariables={customVariables} typedCustomVariables={typedCustomVariables} />
        </div>
      </AccordionContent>
    </AccordionItem>
  )
}
