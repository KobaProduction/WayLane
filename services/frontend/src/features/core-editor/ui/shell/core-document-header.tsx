import type { ComponentProps, ReactNode } from 'react'
import { ArrowLeft } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'

type HeaderProps = Pick<ComponentProps<typeof Input>, 'disabled' | 'readOnly' | 'maxLength' | 'placeholder' | 'isError'> & {
  back: () => void
  name: string
  onNameChange: (value: string) => void
  notes?: ReactNode
}

export function CoreDocumentHeader({ back, name, onNameChange, notes, ...field }: HeaderProps) {
  const { t } = useTranslation()
  return <div className="flex min-w-0 items-start gap-2 sm:items-center sm:gap-3">
    <Button type="button" variant="ghost" size="icon" className="h-11 w-11 shrink-0" aria-label={t('back')} onClick={back}>
      <ArrowLeft className="size-5 rtl:rotate-180" />
    </Button>
    <div className="min-w-0 flex-1 space-y-2">
      <Input className="h-10 max-w-2xl font-medium" value={name} onChange={event => onNameChange(event.target.value)}
        aria-label={t('coreConfigModal.namePlaceholder')} aria-invalid={field.isError}
        placeholder={field.placeholder ?? t('coreConfigModal.namePlaceholder')} disabled={field.disabled}
        isError={field.isError} readOnly={field.readOnly} maxLength={field.maxLength} />
      {notes}
    </div>
  </div>
}
