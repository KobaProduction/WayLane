
import { FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { isBooleanParityField } from '../../lib/xray-parity-field'
import { XrayParityFormControl } from '../shared/xray-parity-form-control'
import { inferParityFieldMode, outboundScalarParityFieldPrefersFullGridWidth, parseOutboundSettingValue } from '../../lib/xray-parity-value'
import type { XrayGeneratedFormField, Outbound } from '@waylane/xray-config-kit'
import type { UseFormReturn } from 'react-hook-form'
import { cn } from '@/shared/lib/utils'
import { ST_PREFIX, humanizeFieldName, patchOutboundWithSettingsMerge, type OutboundCaps } from './outbound-section-values'

interface ProtocolSettingsGridProps {
  ob: Outbound
  settingsOrder: readonly string[]
  outboundCaps: OutboundCaps
  form: UseFormReturn<Record<string, string>>
  patchOutbound: (next: Outbound) => void
}

function ProtocolField({ ob, outboundCaps, form, patchOutbound, jsonKey }: ProtocolSettingsGridProps & { jsonKey: string }) {
  const def = outboundCaps.settingsFieldDefinitions[ob.protocol]?.[jsonKey] as XrayGeneratedFormField | undefined
  if (!def) return null
  const wide = inferParityFieldMode(def) !== 'scalar' || outboundScalarParityFieldPrefersFullGridWidth(def)
  const isBoolean = isBooleanParityField(def)
  const patch = (value: string) => {
    try {
      const parsed = parseOutboundSettingValue(def, value)
      patchOutboundWithSettingsMerge(ob, patchOutbound, flat => ({ ...flat, [jsonKey]: parsed }))
    } catch { /* Wait for valid input. */ }
  }
  return (
    <FormField
      control={form.control}
      name={`${ST_PREFIX}${jsonKey}`}
      render={({ field }) => (
        <FormItem className={cn((wide || isBoolean) && 'sm:col-span-2')}>
          {!isBoolean && <FormLabel className="text-xs font-medium">{humanizeFieldName(jsonKey)}</FormLabel>}
          <XrayParityFormControl
            field={def} value={field.value ?? ''} renderBooleanAsToggleRow={isBoolean}
            onChange={value => { field.onChange(value); patch(value) }}
          />
          <FormMessage />
        </FormItem>
      )}
    />
  )
}

export function ProtocolSettingsGrid(props: ProtocolSettingsGridProps) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {props.settingsOrder.map(jsonKey => <ProtocolField key={jsonKey} {...props} jsonKey={jsonKey} />)}
    </div>
  )
}
