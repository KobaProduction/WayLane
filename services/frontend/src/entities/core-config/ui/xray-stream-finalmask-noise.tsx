import { useFieldArray, type UseFormReturn } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { Plus, Trash2, Copy } from 'lucide-react'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { FormField, FormItem, FormLabel, FormControl } from '@/shared/ui/form'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { StringArrayPopoverInput } from '@/shared/ui/string-array-popover-input'
import { finalmaskArrayLabels, FinalmaskTextField } from './xray-stream-finalmask-fields'

type Translate = ReturnType<typeof useTranslation>['t']
type NoiseFieldProps = { form: UseFormReturn<any>; path: string; t: Translate }

const noiseTypes = ['array', 'str', 'hex', 'base64'] as const

function updateNoiseType(form: UseFormReturn<any>, path: string, value: string) {
  if (value === 'array') {
    form.setValue(path + '.packet', [])
    return
  }

  const currentPacket = form.getValues(path + '.packet')
  if (Array.isArray(currentPacket)) form.setValue(path + '.packet', '')
  if (value === 'exp') {
    // Xray rejects exp with a non-zero rand; omit both randomization fields.
    form.setValue(path + '.rand', undefined)
    form.setValue(path + '.randRange', undefined)
  }
}

function NoiseTypeField({ form, path, t, allowExp }: NoiseFieldProps & { allowExp?: boolean }) {
  return (
    <FormField
      control={form.control}
      name={path + '.type'}
      render={({ field }) => (
        <FormItem className="min-w-0">
          <FormLabel className="text-xs">{t('hostsDialog.noise.type')}</FormLabel>
          <Select onValueChange={value => {
            field.onChange(value)
            updateNoiseType(form, path, value)
          }} value={field.value || 'array'}>
            <FormControl>
              <SelectTrigger className="h-10 text-sm">
                <SelectValue placeholder={t('hostsDialog.noise.type')} />
              </SelectTrigger>
            </FormControl>
            <SelectContent side="top">
              {noiseTypes.map(type => <SelectItem key={type} value={type}>{type}</SelectItem>)}
              {allowExp && <SelectItem value="exp">exp</SelectItem>}
            </SelectContent>
          </Select>
        </FormItem>
      )}
    />
  )
}

function encodePacket(items: string[]): Array<number | string> {
  return items.map(value => {
    const number = Number(value)
    return isNaN(number) ? value : number
  })
}

function NoisePacketField({ form, path, t, isArrayType, isExpType }: NoiseFieldProps & { isArrayType: boolean; isExpType?: boolean }) {
  const packetLabel = t('hostsDialog.noise.packet')
  const packetPlaceholder = t(isExpType ? 'hostsDialog.finalmask.noiseExpPlaceholder' : 'hostsDialog.noise.packet')
  return (
    <FormField
      control={form.control}
      name={path + '.packet'}
      render={({ field }) => (
        <FormItem className="min-w-0 sm:col-span-2">
          <FormLabel className="text-xs">{packetLabel}</FormLabel>
          <FormControl>
            {isArrayType ? (
              <StringArrayPopoverInput
                value={Array.isArray(field.value) ? field.value.map(String) : []}
                onChange={(items: string[]) => field.onChange(encodePacket(items))}
                placeholder={packetLabel}
                {...finalmaskArrayLabels(t)}
                className="min-h-10"
              />
            ) : (
              <Input placeholder={packetPlaceholder} {...field} value={typeof field.value === 'string' ? field.value : ''} className="h-10 text-sm" />
            )}
          </FormControl>
        </FormItem>
      )}
    />
  )
}

function NoiseRandFields({ form, path, t }: NoiseFieldProps) {
  return (
    <>
      <FinalmaskTextField form={form} name={path + '.rand'} label={t('hostsDialog.noise.rand')}
        placeholder={t('hostsDialog.finalmask.noiseRandPlaceholder')} className="min-w-0" inputClassName="h-10 text-sm" />
      <FinalmaskTextField form={form} name={path + '.randRange'} label={t('hostsDialog.finalmask.noiseRandRange')}
        placeholder={t('hostsDialog.finalmask.noiseRandRangePlaceholder')} className="min-w-0" inputClassName="h-10 text-sm" />
    </>
  )
}

type NoiseRowProps = NoiseFieldProps & { index: number; allowExp?: boolean; duplicate: () => void; remove: () => void }

function NoiseRowButtons({ index, duplicate, remove, t }: Pick<NoiseRowProps, 'index' | 'duplicate' | 'remove' | 't'>) {
  return (
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground text-xs">{index + 1}</span>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="hover:bg-muted h-9 w-9 transition-colors"
            onClick={() => duplicate()}
            title={t('hostsDialog.noise.duplicateNoise')}
            aria-label={t('hostsDialog.noise.duplicateNoise')}
          >
            <Copy className="h-3.5 w-3.5" />
          </Button>
          <Button type="button" variant="ghost" size="icon" className="text-destructive hover:bg-destructive/10 h-9 w-9" onClick={() => remove()} aria-label={t('hostsDialog.noise.removeNoise')}>
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
  )
}

function NoiseSettingsRow({ form, path, t, index, allowExp, duplicate, remove }: NoiseRowProps) {
  const type = form.watch(path + '.type')
  const isArrayType = type === 'array'
  const isExpType = allowExp && type === 'exp'
  const fieldProps = { form, path, t }
  return (
    <div className="bg-background space-y-2 rounded-md border p-2">
      <NoiseRowButtons {...{ index, duplicate, remove, t }} />
      <NoiseTypeField {...fieldProps} allowExp={allowExp} />
      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
        <NoisePacketField {...fieldProps} {...{ isArrayType, isExpType }} />
        <FinalmaskTextField form={form} name={path + '.delay'} label={t('hostsDialog.noise.delay')}
          placeholder={t('hostsDialog.noise.delayPlaceholder')} className="min-w-0" inputClassName="h-10 text-sm" />
        {!isExpType && <NoiseRandFields {...fieldProps} />}
      </div>
      {isExpType && <p className="text-muted-foreground text-xs leading-relaxed">{t('hostsDialog.finalmask.noiseExpVersionHint')}</p>}
    </div>
  )
}

interface XrayNoiseSettingsListProps {
  form: UseFormReturn<any>
  name: string
  label: string
  allowExp?: boolean
}

export function XrayNoiseSettingsList({ form, name, label, allowExp }: XrayNoiseSettingsListProps) {
  const { t } = useTranslation()
  const { fields, append, remove, insert } = useFieldArray({
    control: form.control,
    name,
  })

  const handleDuplicate = (index: number) => {
    const item = form.getValues(`${name}.${index}`)
    if (item) {
      insert(index + 1, { ...item })
    }
  }

  return (
    <div className="bg-muted/10 space-y-3 rounded-md border p-3">
      <div className="flex items-center justify-between">
        <span className="text-muted-foreground text-xs font-semibold">{label}</span>
        <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={() => append({ type: 'array', packet: [], delay: '', rand: '', randRange: '0-255' })}>
          <Plus className="mr-1 h-3.5 w-3.5" />
          {t('hostsDialog.noise.addNoise', { defaultValue: 'Add' })}
        </Button>
      </div>

      <div className="space-y-2">
        {fields.map((field, index) => (
          <NoiseSettingsRow key={field.id} form={form} path={`${name}.${index}`} t={t} index={index} allowExp={allowExp}
            duplicate={() => handleDuplicate(index)} remove={() => remove(index)} />
        ))}

        {fields.length === 0 && <div className="text-muted-foreground py-4 text-center text-xs">{t('hostsDialog.noise.noNoiseSettings', { defaultValue: 'No noise items' })}</div>}
      </div>
    </div>
  )
}
