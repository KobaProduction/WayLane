import type { ReactNode } from 'react'
import { Label } from '@/shared/ui/label'
import { cn } from '@/shared/lib/utils'

export function FieldRow({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={cn('flex w-full min-w-0 flex-col gap-2.5', wide && 'sm:col-span-2')}>
      <Label className="text-xs font-medium">{label}</Label>
      <div className="w-full min-w-0">{children}</div>
    </div>
  )
}
