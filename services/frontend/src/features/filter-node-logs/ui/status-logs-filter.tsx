import { CheckIcon } from 'lucide-react'
import type React from 'react'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Command, CommandGroup, CommandItem, CommandList } from '@/shared/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/popover'
import { Separator } from '@/shared/ui/separator'
import { cn } from '@/shared/lib/utils'
import { useTranslation } from 'react-i18next'

interface StatusLogsFilterProps {
  value?: string[]
  setValue?: (value: string[]) => void
  title?: string
  options: {
    label: string
    value: string
    icon?: React.ComponentType<{ className?: string }>
  }[]
}

type LogOption = StatusLogsFilterProps['options'][number]
type StatusVariant = 'red' | 'orange' | 'blue' | 'yellow' | 'blank'

const variants = new Map<string, StatusVariant>([
  ['error', 'red'], ['warning', 'orange'], ['info', 'blue'], ['debug', 'yellow'],
])
const badgeClass = 'rounded-sm px-1 font-normal'

function statusVariant(value?: string): StatusVariant {
  return variants.get(value ?? '') ?? 'blank'
}

function LogBadges({ values, options }: { values: Set<string>; options: LogOption[] }) {
  const { t } = useTranslation()
  if (!values.size) return <Badge variant="blank" className={badgeClass}>{t('nodes.logs.all')}</Badge>
  const first = options.find(option => values.has(option.value))
  return <>
    <Badge variant={statusVariant(first?.value)} className={badgeClass}>{t(first?.label || '')}</Badge>
    {values.size > 1 && <Badge variant="blank" className={badgeClass}>+{values.size - 1}</Badge>}
  </>
}

function LogOptionCheck({ selected }: { selected: boolean }) {
  const style = 'border-primary mr-2 flex h-4 w-4 items-center rounded-sm border'
  return <div className={cn(style, selected ? 'bg-primary text-primary-foreground' : 'opacity-50 [&_svg]:invisible')}>
    <CheckIcon className="h-4 w-4" />
  </div>
}

function LogFilterItem({ selected, option, onSelect }: { selected: boolean; option: LogOption; onSelect: () => void }) {
  const { t } = useTranslation()
  return <CommandItem onSelect={onSelect}>
    <LogOptionCheck selected={selected} />
    {option.icon && <option.icon className="text-muted-foreground mr-2 h-4 w-4" />}
    <Badge variant={statusVariant(option.value)}>{t(option.label)}</Badge>
  </CommandItem>
}

function toggledLogFilters(values: Set<string>, option: string) {
  const next = new Set(values)
  if (next.has(option)) next.delete(option)
  else next.add(option)
  return Array.from(next)
}

export function StatusLogsFilter({ value = [], setValue, title, options }: StatusLogsFilterProps) {
  const { t } = useTranslation()
  const selectedValues = new Set(value)
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="bg-input h-9 w-full min-w-0 justify-start text-sm lg:w-auto">
          <span className="truncate">{title}</span>
          <Separator orientation="vertical" className="mx-2 h-4 shrink-0" />
          <div className="flex min-w-0 items-center gap-1 overflow-hidden"><LogBadges values={selectedValues} options={options} /></div>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[200px] p-0" align="start">
        <Command><CommandList><CommandGroup>
          <CommandItem onSelect={() => setValue?.([])}>
            <LogOptionCheck selected={!selectedValues.size} />
            <Badge variant="blank">{t('nodes.logs.all')}</Badge>
          </CommandItem>
          {options.map(option => <LogFilterItem key={option.value} option={option} selected={selectedValues.has(option.value)}
            onSelect={() => setValue?.(toggledLogFilters(selectedValues, option.value))} />)}
        </CommandGroup></CommandList></Command>
      </PopoverContent>
    </Popover>
  )
}
