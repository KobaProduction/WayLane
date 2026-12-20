import { Search } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Checkbox } from '@/shared/ui/checkbox'
import { Input } from '@/shared/ui/input'

type SearchProps = { value: string; onChange: (value: string) => void; disabled?: boolean }

export function GroupSearch({ value, onChange, disabled }: SearchProps) {
  const { t } = useTranslation()
  const label = t('subscriptionOperator.groupSearch')
  return <div className="relative min-w-32 flex-1">
    <Search className="text-muted-foreground absolute start-2 top-2.5 size-4" aria-hidden="true" />
    <Input type="search" className="ps-8" aria-label={label} placeholder={label} maxLength={128}
      value={value} onChange={event => onChange(event.target.value)} disabled={disabled} />
  </div>
}

type OptionProps = {
  checked: boolean | 'indeterminate'
  onChange: (checked: boolean) => void
  label: string
  disabled?: boolean
  all?: boolean
}

export function GroupOption({ checked, onChange, label, disabled, all }: OptionProps) {
  return <label className={'hover:bg-accent flex cursor-pointer items-center gap-2 rounded-md p-2 text-sm ' + (all ? 'border font-medium' : '')}>
    <Checkbox checked={checked} aria-label={label} disabled={disabled} onCheckedChange={value => onChange(value === true)} />
    <span className="break-all">{label}</span>
  </label>
}
