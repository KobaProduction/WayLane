import type { Control, FieldPath, FieldValues } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { DecimalInput } from '@/shared/ui/decimal-input'
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { bytesToFormGigabytes, formatBytes, gbToBytes } from '@/shared/lib/formatByte'
import type { RoleLimitField } from '../model/limits'

const ONE_GB_IN_BYTES = 1024 ** 3
const LIMIT_PAIRS = [
  ['data_limit_min', 'data_limit_max'],
  ['expire_days_min', 'expire_days_max'],
  ['min_hwid_per_user', 'max_hwid_per_user'],
  ['on_hold_timeout_days_min', 'on_hold_timeout_days_max'],
] as const satisfies readonly (readonly [RoleLimitField, RoleLimitField])[]

interface DataLimitInputProps {
  field: { value: unknown; onChange: (value: number | null) => void }
  label: string
  roleLimit?: boolean
}

export function DataLimitInput({ field, label, roleLimit = false }: DataLimitInputProps) {
  const { t } = useTranslation()
  const value = typeof field.value === 'number' ? field.value : null
  return (
    <FormItem className="relative">
      <FormLabel className={roleLimit ? 'text-xs' : undefined}>{label}</FormLabel>
      <FormControl>
        <div className="relative">
          <DecimalInput
            placeholder={roleLimit && value === 0 ? '0' : t('adminRoles.unlimited', { defaultValue: 'Unlimited' })}
            value={value == null ? null : bytesToFormGigabytes(value)}
            onValueChange={next => field.onChange(gbToBytes(next) ?? null)}
            zeroValue={roleLimit ? 0 : undefined}
            keepZeroOnBlur={roleLimit}
            className="pr-10"
          />
          <span className="text-muted-foreground pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs font-medium">{t('subscriptionDialog.gb', { defaultValue: 'GB' })}</span>
        </div>
      </FormControl>
      {value != null && value > 0 && value < ONE_GB_IN_BYTES && (
        <p dir="ltr" className="text-muted-foreground mt-1 w-full text-end text-[11px]">
          {formatBytes(value)}
        </p>
      )}
      <FormMessage />
    </FormItem>
  )
}

function NumericRoleLimit({
  field, label, placeholder,
}: { field: DataLimitInputProps['field']; label: string; placeholder: string }) {
  return (
    <FormItem>
      <FormLabel className="text-xs">{label}</FormLabel>
      <FormControl>
        <DecimalInput
          placeholder={field.value === 0 ? '0' : placeholder}
          value={typeof field.value === 'number' ? field.value : null}
          zeroValue={0} keepZeroOnBlur onValueChange={value => field.onChange(value ?? null)}
        />
      </FormControl>
      <FormMessage />
    </FormItem>
  )
}

interface RoleLimitFieldsProps<T extends FieldValues> {
  control: Control<T>
  path: (key: RoleLimitField) => FieldPath<T>
  inherit?: boolean
}

export function RoleLimitFields<T extends FieldValues>({ control, path, inherit = false }: RoleLimitFieldsProps<T>) {
  const { t } = useTranslation()
  const unlimited = t('adminRoles.unlimited', { defaultValue: 'Unlimited' })
  const placeholder = inherit ? t('adminRoles.inherit', { defaultValue: 'Inherit' }) : unlimited

  const renderLimit = (key: RoleLimitField) => {
    const label = key === 'max_users'
      ? t('adminRoles.limitFields.max_users', { defaultValue: 'Max subscriptions' })
      : t(`adminRoles.limitFields.${key}`)
    return (
      <FormField
        key={key} control={control} name={path(key)}
        render={({ field }) => key === 'data_limit_min' || key === 'data_limit_max'
          ? <DataLimitInput field={field} label={label} roleLimit />
          : <NumericRoleLimit field={field} label={label} placeholder={key === 'max_users' ? unlimited : placeholder} />}
      />
    )
  }

  return (
    <div className="space-y-3">
      {renderLimit('max_users')}
      {LIMIT_PAIRS.map(pair => (
        <div key={pair[0]} className="grid gap-3 sm:grid-cols-2">
          {pair.map(renderLimit)}
        </div>
      ))}
    </div>
  )
}
