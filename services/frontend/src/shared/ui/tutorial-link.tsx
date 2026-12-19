import { HelpCircle } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from './button'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './tooltip'

export function TutorialLink({ href }: { href: string }) {
  const { t } = useTranslation()
  const label = t('tutorial', { defaultValue: 'View tutorial' })
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button asChild variant="ghost" size="icon" className="text-primary hover:bg-primary/5 hover:text-primary">
            <a href={href} target="_blank" rel="noopener noreferrer" aria-label={label}>
              <HelpCircle aria-hidden="true" />
            </a>
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          <p>{label}</p>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
