import { Plus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'

export function SectionAddButton({ label, onClick, disabled, variant }: { label: string; onClick: () => void; disabled?: boolean; variant?: 'outline' | 'default' }) {
  const { t } = useTranslation()
  return <Button type="button" size="sm" disabled={disabled} variant={variant} onClick={onClick}>
    <Plus className="size-4" aria-hidden />{t(label)}
  </Button>
}
