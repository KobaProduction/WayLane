import { useId, type ReactNode } from 'react'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { Label } from '@/shared/ui/label'
import { Select, SelectContent, SelectTrigger, SelectValue } from '@/shared/ui/select'

type Props = {
  label: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  disabled?: boolean
  children: ReactNode
}

export function CoreVersionSelect({ label, value, onChange, placeholder, disabled, children }: Props) {
  const id = useId()
  const dir = useDirDetection()
  return <div className="min-w-0 space-y-1">
    <Label htmlFor={id} className="block">{label}</Label>
    <Select value={value} onValueChange={onChange} disabled={disabled} dir={dir}>
      <SelectTrigger id={id} dir={dir} className="w-full min-w-0">
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent dir={dir}>{children}</SelectContent>
    </Select>
  </div>
}
