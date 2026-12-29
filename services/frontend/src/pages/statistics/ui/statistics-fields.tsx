import { useId, type ComponentProps } from 'react'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { compactUuidLabel } from '@/shared/lib/compact-identifier'
import { Checkbox } from '@/shared/ui/checkbox'
import { Input } from '@/shared/ui/input'
import { Label } from '@/shared/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'

type Option<T extends string> = { value: T; label: string; disabled?: boolean }
type SelectProps<T extends string> = {
  label: string
  value: T
  options: readonly Option<T>[]
  onChange: (value: T) => void
  disabled?: boolean
}

const selectValue = (value: string) => 'statistics:' + value

export function StatisticsSelect<T extends string>({ label, value, options, onChange, disabled }: SelectProps<T>) {
  const id = useId()
  const dir = useDirDetection()
  const current = options.find(item => item.value === value)
  const choose = (key: string) => {
    const item = options.find(option => !option.disabled && selectValue(option.value) === key)
    if (item) onChange(item.value)
  }
  return <div className="min-w-0 space-y-1.5">
    <Label htmlFor={id}>{label}</Label>
    <Select value={current ? selectValue(value) : ''} disabled={disabled} onValueChange={choose} dir={dir}>
      <SelectTrigger id={id} title={current?.label} className="max-w-full"><SelectValue placeholder={label} /></SelectTrigger>
      <SelectContent dir={dir}>
        {options.map(item => <SelectItem key={item.value} value={selectValue(item.value)} textValue={item.label} title={item.label} disabled={item.disabled}>
          {compactUuidLabel(item.label)}
        </SelectItem>)}
      </SelectContent>
    </Select>
  </div>
}

type InputProps = Omit<ComponentProps<typeof Input>, 'id'> & { label: string }

export function StatisticsInput({ label, ...props }: InputProps) {
  const id = useId()
  return <div className="min-w-0 space-y-1.5">
    <Label htmlFor={id}>{label}</Label>
    <Input id={id} {...props} />
  </div>
}

type CheckProps = { label: string; accessibleLabel?: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean }

export function StatisticsCheck({ label, accessibleLabel, checked, onChange, disabled }: CheckProps) {
  const id = useId()
  return <div className="flex min-w-0 items-center gap-2">
    <Checkbox id={id} aria-label={accessibleLabel} checked={checked} disabled={disabled} onCheckedChange={value => onChange(value === true)} />
    <Label htmlFor={id} className="min-w-0 break-words leading-tight">{label}</Label>
  </div>
}
