import type { UseFormReturn } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { Input } from '@/shared/ui/input'
import { FormField, FormItem, FormLabel, FormControl } from '@/shared/ui/form'
import { FinalmaskStringArrayField, JsonArrayField } from './xray-stream-finalmask-fields'

export function FragmentSettingsForm({ prefix, form }: { prefix: string; form: UseFormReturn<any> }) {
  const { t } = useTranslation()
  return (
    <div className="bg-background space-y-3 rounded-md border p-3">
      <div className="grid grid-cols-2 gap-3">
        <FormField
          control={form.control}
          name={`${prefix}.packets`}
          render={({ field: inputField }) => (
            <FormItem>
              <FormLabel className="text-xs">{t('hostsDialog.finalmask.packets')}</FormLabel>
              <FormControl>
                <Input placeholder={t('hostsDialog.finalmask.packetsPlaceholder')} {...inputField} value={inputField.value || ''} className="h-8 text-xs" />
              </FormControl>
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name={`${prefix}.maxSplit`}
          render={({ field: inputField }) => (
            <FormItem>
              <FormLabel className="text-xs">{t('hostsDialog.finalmask.maxSplit')}</FormLabel>
              <FormControl>
                <Input placeholder={t('hostsDialog.finalmask.maxSplitPlaceholder')} {...inputField} value={inputField.value ?? ''} className="h-8 text-xs" />
              </FormControl>
            </FormItem>
          )}
        />
      </div>
      <FinalmaskStringArrayField form={form} name={`${prefix}.lengths`} label={t('hostsDialog.finalmask.lengths')} placeholder={t('hostsDialog.finalmask.lengthsPlaceholder')} coerceToString t={t} />
      <FinalmaskStringArrayField form={form} name={`${prefix}.delays`} label={t('hostsDialog.finalmask.delays')} placeholder={t('hostsDialog.finalmask.delaysPlaceholder')} coerceToString t={t} />
    </div>
  )
}

// Sudoku Settings Form
// ==========================================
export function SudokuSettingsForm({ prefix, form }: { prefix: string; form: UseFormReturn<any> }) {
  const { t } = useTranslation()
  return (
    <div className="bg-background grid grid-cols-2 gap-3 rounded-md border p-3">
      <FormField
        control={form.control}
        name={`${prefix}.password`}
        render={({ field: inputField }) => (
          <FormItem>
            <FormLabel className="text-xs">{t('hostsDialog.finalmask.password')}</FormLabel>
            <FormControl>
              <Input placeholder={t('hostsDialog.finalmask.password')} {...inputField} value={inputField.value || ''} className="h-8 text-xs" />
            </FormControl>
          </FormItem>
        )}
      />
      <FormField
        control={form.control}
        name={`${prefix}.ascii`}
        render={({ field: inputField }) => (
          <FormItem>
            <FormLabel className="text-xs">{t('hostsDialog.finalmask.ascii')}</FormLabel>
            <FormControl>
              <Input placeholder={t('hostsDialog.finalmask.asciiPlaceholder')} {...inputField} value={inputField.value || ''} className="h-8 text-xs" />
            </FormControl>
          </FormItem>
        )}
      />
      <FormField
        control={form.control}
        name={`${prefix}.customTable`}
        render={({ field: inputField }) => (
          <FormItem>
            <FormLabel className="text-xs">{t('hostsDialog.finalmask.customTable')}</FormLabel>
            <FormControl>
              <Input placeholder={t('hostsDialog.finalmask.customTable')} {...inputField} value={inputField.value || ''} className="h-8 text-xs" />
            </FormControl>
          </FormItem>
        )}
      />
      <FinalmaskStringArrayField form={form} name={`${prefix}.customTables`} label={t('hostsDialog.finalmask.customTables')} placeholder={t('hostsDialog.finalmask.customTablesPlaceholder')} t={t} />
      <FormField
        control={form.control}
        name={`${prefix}.paddingMin`}
        render={({ field: inputField }) => (
          <FormItem>
            <FormLabel className="text-xs">{t('hostsDialog.finalmask.paddingMin')}</FormLabel>
            <FormControl>
              <Input
                type="number"
                placeholder="0"
                {...inputField}
                value={inputField.value ?? ''}
                onChange={e => inputField.onChange(e.target.value === '' ? undefined : Number(e.target.value))}
                className="h-8 text-xs"
              />
            </FormControl>
          </FormItem>
        )}
      />
      <FormField
        control={form.control}
        name={`${prefix}.paddingMax`}
        render={({ field: inputField }) => (
          <FormItem>
            <FormLabel className="text-xs">{t('hostsDialog.finalmask.paddingMax')}</FormLabel>
            <FormControl>
              <Input
                type="number"
                placeholder="0"
                {...inputField}
                value={inputField.value ?? ''}
                onChange={e => inputField.onChange(e.target.value === '' ? undefined : Number(e.target.value))}
                className="h-8 text-xs"
              />
            </FormControl>
          </FormItem>
        )}
      />
    </div>
  )
}

export function XmcSettingsForm({ prefix, form }: { prefix: string; form: UseFormReturn<any> }) {
  const { t } = useTranslation()
  return (
    <div className="space-y-3 bg-background p-3 rounded-md border">
      <div className="grid grid-cols-2 gap-3">
        <FormField
          control={form.control}
          name={`${prefix}.hostname`}
          render={({ field: inputField }) => (
            <FormItem>
              <FormLabel className="text-xs">{t('hostsDialog.finalmask.hostname')}</FormLabel>
              <FormControl>
                <Input placeholder={t('hostsDialog.finalmask.hostname')} {...inputField} value={inputField.value || ''} className="h-8 text-xs" />
              </FormControl>
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name={`${prefix}.password`}
          render={({ field: inputField }) => (
            <FormItem>
              <FormLabel className="text-xs">{t('hostsDialog.finalmask.password')}</FormLabel>
              <FormControl>
                <Input placeholder={t('hostsDialog.finalmask.password')} {...inputField} value={inputField.value || ''} className="h-8 text-xs" />
              </FormControl>
            </FormItem>
          )}
        />
      </div>
      <JsonArrayField form={form} name={`${prefix}.profiles`} label={t('hostsDialog.finalmask.profilesJson')} />
      <FinalmaskStringArrayField form={form} name={`${prefix}.usernames`} label={t('hostsDialog.finalmask.legacyUsernames')} placeholder={t('hostsDialog.finalmask.usernamesPlaceholder')} className="col-span-2" t={t} />
    </div>
  )
}
