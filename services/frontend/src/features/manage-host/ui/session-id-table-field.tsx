import type { HostFormValues } from '@/entities/host'
import type { Control, ControllerRenderProps } from 'react-hook-form'
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { useEffect, useState } from 'react'

// Predefined sessionIDTable aliases recognized by Xray 26.6.22+.
const SESSION_ID_TABLE_PRESETS = ['ALPHABET', 'Alphabet', 'BASE36', 'Base62', 'HEX', 'alphabet', 'base36', 'hex', 'number']

type SessionField = ControllerRenderProps<HostFormValues, 'transport_settings.xhttp_settings.session_id_table'>
type Translate = (key: string, opts?: any) => string
interface SessionChoiceProps {
  field: SessionField
  t: Translate
  customMode: boolean
  setCustomMode: (custom: boolean) => void
}

function SessionTableChoice({ field, t, customMode, setCustomMode }: SessionChoiceProps) {
  const value: string = field.value ?? ''
  const isPreset = SESSION_ID_TABLE_PRESETS.includes(value)
  const showCustom = customMode || (value !== '' && !isPreset)
  const selectValue = showCustom ? '__custom' : value === '' ? '__default' : value
  return (
    <FormItem>
      <FormLabel>{t('hostsDialog.xhttp.sessionIdTable', { defaultValue: 'Session ID Table' })}</FormLabel>
      <Select
        value={selectValue}
        onValueChange={v => {
          if (v === '__default') {
            setCustomMode(false)
            field.onChange(undefined)
          } else if (v === '__custom') {
            setCustomMode(true)
            field.onChange('')
          } else {
            setCustomMode(false)
            field.onChange(v)
          }
        }}
      >
        <FormControl>
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
        </FormControl>
        <SelectContent>
          <SelectItem value="__default">{t('hostsDialog.xhttp.defaultMode', { defaultValue: 'Use default' })}</SelectItem>
          {SESSION_ID_TABLE_PRESETS.map(preset => (
            <SelectItem key={preset} value={preset}>
              {preset}
            </SelectItem>
          ))}
          <SelectItem value="__custom">{t('hostsDialog.xhttp.customValue', { defaultValue: 'Custom' })}</SelectItem>
        </SelectContent>
      </Select>
      {showCustom && (
        <FormControl>
          <Input
            className="mt-2"
            dir="ltr"
            value={value}
            onChange={e => field.onChange(e.target.value)}
            placeholder={t('hostsDialog.xhttp.sessionIdTableCustomPlaceholder', { defaultValue: 'Enter custom characters (ASCII)' })}
          />
        </FormControl>
      )}
      <FormMessage />
    </FormItem>
  )
}

export function SessionIdTableField({ control, t, isDialogOpen }: { control: Control<HostFormValues>; t: Translate; isDialogOpen: boolean }) {
  const [customMode, setCustomMode] = useState(false)

  useEffect(() => {
    if (isDialogOpen) setCustomMode(false)
  }, [isDialogOpen])

  return (
    <FormField
      control={control}
      name="transport_settings.xhttp_settings.session_id_table"
      render={({ field }) => <SessionTableChoice field={field} t={t} customMode={customMode} setCustomMode={setCustomMode} />}
    />
  )
}
