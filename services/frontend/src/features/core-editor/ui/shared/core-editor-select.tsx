import { useId } from 'react'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { cn } from '@/shared/lib/utils'
import { Label } from '@/shared/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'

export type CoreEditorOption<Value extends string = string> = { value: Value; label: string; disabled?: boolean }

export function coreEditorOptions<const Value extends string>(values: readonly Value[]): CoreEditorOption<Value>[] {
  return [...new Set(values)].map(value => ({ value, label: value }))
}

type Props<Value extends string> = {
  label: string; value?: Value; options: readonly CoreEditorOption<Value>[]
  onValueChange: (value: Value) => void; disabled?: boolean
  className?: string; invalid?: boolean; hideLabel?: boolean; placeholder?: string
}

// Radix reserves the blank string for placeholder; an explicit blank domain choice is still a real item.
const optionValue = (value: string) => 'option:' + value

export function CoreEditorSelect<Value extends string>({
  label, value, options, onValueChange, disabled, className, invalid, hideLabel, placeholder = '—',
}: Props<Value>) {
  const id = useId()
  const dir = useDirDetection()
  const selected = options.find(option => option.value === value)
  function choose(value: string) {
    const option = options.find(item => optionValue(item.value) === value)
    if (option && !option.disabled && !disabled) onValueChange(option.value)
  }
  return <div className={cn('min-w-0 space-y-1.5', className)}>
    <Label id={id + '-label'} htmlFor={id} className={hideLabel ? 'sr-only' : undefined}>{label}</Label>
    <Select dir={dir} value={selected ? optionValue(selected.value) : ''} onValueChange={choose} disabled={disabled}>
      <SelectTrigger aria-invalid={invalid} className={cn(invalid && 'border-destructive')} id={id} aria-labelledby={id + '-label'}><SelectValue placeholder={placeholder} /></SelectTrigger>
      <SelectContent>{options.map(option => <SelectItem key={option.value} value={optionValue(option.value)} disabled={option.disabled}>
        {option.label}
      </SelectItem>)}</SelectContent>
    </Select>
  </div>
}
