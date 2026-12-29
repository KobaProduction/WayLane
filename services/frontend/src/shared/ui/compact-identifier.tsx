import type { ReactElement } from 'react'
import { compactIdentifier } from '../lib/compact-identifier'
import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip'

type CompactIdentifierProps = {
  value: string
  children?: (label: ReactElement) => ReactElement
}

export function CompactIdentifier({ value, children }: CompactIdentifierProps) {
  const display = compactIdentifier(value)
  const label = <bdi dir="ltr" className="font-mono text-[0.93em] whitespace-nowrap">
    {display}
  </bdi>
  const trigger = children ? children(label) : label
  if (display === value) return trigger

  return <Tooltip>
    <TooltipTrigger asChild tabIndex={children ? undefined : 0}>{trigger}</TooltipTrigger>
    <TooltipContent dir="ltr" className="font-mono break-all">{value}</TooltipContent>
  </Tooltip>
}
