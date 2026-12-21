import { Button } from './button'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './tooltip'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { getDocsUrl } from '@/shared/lib/docs-url'
import Snowfall from './snowfall'
import { cn } from '@/shared/lib/utils'
import { LucideIcon, Plus } from 'lucide-react'
import { TutorialLink } from './tutorial-link'
import { useTranslation } from 'react-i18next'
import { useLocation } from 'react-router'

interface PageHeaderProps {
  title: string
  description?: string
  buttonText?: string
  onButtonClick?: () => void
  buttonIcon?: LucideIcon
  buttonTooltip?: string
  tutorialUrl?: string | false
  className?: string
}

export default function PageHeader({ title, description, buttonText, onButtonClick, buttonIcon: Icon = Plus, buttonTooltip, tutorialUrl, className }: PageHeaderProps) {
  const { t } = useTranslation()
  const dir = useDirDetection()
  const location = useLocation()

  // Generate tutorial URL if not provided
  const docsUrl = tutorialUrl || getDocsUrl(location.pathname)

  return (
    <div dir={dir} className={cn('bg-background/80 sticky top-0 z-20 mx-auto flex w-full flex-row items-start justify-between gap-4 overflow-hidden px-4 py-4 backdrop-blur-md md:pt-6', className)}>
      <Snowfall className="snowfall--header" />
      <div className="relative z-10 flex min-w-0 flex-1 flex-col gap-y-1">
        <div className="flex min-w-0 items-center gap-2.5">
          <h1 className="truncate text-xl sm:text-2xl font-semibold tracking-tight">{t(title)}</h1>
          {tutorialUrl !== false && <TutorialLink href={docsUrl} />}
        </div>
        {description && <span className="text-muted-foreground text-sm leading-relaxed whitespace-normal">{t(description)}</span>}
      </div>
      {buttonText && onButtonClick && (
        <div className="relative z-10 shrink-0">
          {buttonTooltip ? (
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button className="flex items-center" onClick={onButtonClick} size="sm">
                    {Icon && <Icon />}
                    <span>{t(buttonText)}</span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  <p>{buttonTooltip}</p>
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          ) : (
            <Button className="flex items-center" onClick={onButtonClick} size="sm">
              {Icon && <Icon />}
              <span>{t(buttonText)}</span>
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
