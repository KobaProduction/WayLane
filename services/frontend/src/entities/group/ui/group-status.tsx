import { CircleCheck, CircleHelp, CircleMinus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/shared/lib/utils'

export function GroupStatus({ disabled, iconOnly = false }: { disabled?: boolean; iconOnly?: boolean }) {
  const { t } = useTranslation()
  const Icon = disabled === undefined ? CircleHelp : disabled ? CircleMinus : CircleCheck
  const state = disabled === undefined ? 'unknown' : disabled ? 'disabled' : 'active'
  const label = t(`groupCatalog.status.${state}`)
  return <span className="inline-flex shrink-0 items-center gap-1" title={label}>
    <Icon aria-hidden="true" className={cn('size-3.5', state === 'active' ? 'text-green-600 dark:text-green-400' : 'text-muted-foreground')} />
    <span className={cn(iconOnly && 'sr-only')}>{label}</span>
  </span>
}
