import type { ReactNode } from 'react'
import { ArrowLeft } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'

type HeaderProps = { engine: string; back: () => void; children: ReactNode; notes?: ReactNode }

/** Route, rename rules and native diagnostics belong to the adapter; navigation and identity do not. */
export function CoreDocumentHeader({ engine, back, children, notes }: HeaderProps) {
  const { t } = useTranslation()
  return <div className="flex min-w-0 items-start gap-2 sm:items-center sm:gap-3">
    <Button type="button" variant="ghost" size="icon" className="h-11 w-11 shrink-0" aria-label={t('back')} onClick={back}>
      <ArrowLeft className="size-5 rtl:rotate-180" />
    </Button>
    <div className="min-w-0 flex-1 space-y-2">
      <div className="grid max-w-2xl grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:gap-3">
        {children}
        <Badge variant="outline" aria-label={t('coreConfigModal.backendType')}>{engine}</Badge>
      </div>
      {notes}
    </div>
  </div>
}
