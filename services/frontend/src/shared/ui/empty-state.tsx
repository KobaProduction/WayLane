import { CardContent } from './card'
import { TrendingUp, Database, Wifi, Activity } from 'lucide-react'
import { useTranslation } from 'react-i18next'

interface EmptyStateProps {
  type: 'no-data' | 'no-nodes' | 'loading' | 'error'
  title?: string
  description?: string
  icon?: React.ReactNode
  className?: string
}

type Translate = ReturnType<typeof useTranslation>['t']

const visualPresets = {
  'no-data': {
    icon: TrendingUp,
    iconClass: 'text-muted-foreground/50 h-12 w-12',
    title: 'statistics.noDataAvailable',
    description: 'statistics.noDataDescription',
  },
  'no-nodes': {
    icon: Database,
    iconClass: 'text-muted-foreground/50 h-12 w-12',
    title: 'statistics.noNodesAvailable',
    description: 'statistics.noNodesDescription',
  },
  loading: {
    icon: Activity,
    iconClass: 'text-muted-foreground/50 h-12 w-12 animate-pulse',
    title: 'loading',
    description: 'statistics.loadingDescription',
  },
  error: {
    icon: Wifi,
    iconClass: 'text-destructive/50 h-12 w-12',
    title: 'errors.failedToLoad',
    description: 'errors.connectionFailed',
  },
} as const

function emptyStateContent(type: EmptyStateProps['type'], overrides: Omit<EmptyStateProps, 'type' | 'className'>, t: Translate) {
  const known = Object.prototype.hasOwnProperty.call(visualPresets, type)
  const preset = known ? visualPresets[type] : visualPresets['no-data']
  const Icon = preset.icon

  return {
    icon: (known && overrides.icon) || <Icon className={preset.iconClass} />,
    title: (known && overrides.title) || t(preset.title),
    description: (known && overrides.description) || t(preset.description),
  }
}

export function EmptyState({ type, title, description, icon, className = 'max-h-[300px] min-h-[200px]' }: EmptyStateProps) {
  const { t } = useTranslation()

  const content = emptyStateContent(type, { title, description, icon }, t)

  return (
    <div className={`flex h-full w-full flex-col items-center justify-center ${className}`}>
      <div className="flex max-w-md flex-col items-center gap-4 text-center">
        <div className="bg-muted/30 flex h-20 w-20 items-center justify-center rounded-full">{content.icon}</div>
        <div className="space-y-2">
          <h3 className="text-foreground text-lg font-semibold">{content.title}</h3>
          <p className="text-muted-foreground text-sm leading-relaxed">{content.description}</p>
        </div>
      </div>
    </div>
  )
}

export function ChartEmptyState({ type, title, description, icon, className = 'max-h-[300px] min-h-[200px]' }: EmptyStateProps) {
  return (
    <CardContent className="pt-6">
      <EmptyState type={type} title={title} description={description} icon={icon} className={className} />
    </CardContent>
  )
}
