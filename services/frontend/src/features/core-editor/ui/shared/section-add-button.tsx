import { Plus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'

export function SectionAddButton({ label, onClick }: { label: string; onClick: () => void }) {
  const { t } = useTranslation()
  return <Button type="button" size="sm" onClick={onClick}>
    <Plus className="size-4" aria-hidden />{t(label)}
  </Button>
}
