import { cn } from '@/shared/lib/utils'
import { Button } from './button'

export function EditableTitleButton({ title, onEdit }: { title: string; onEdit?: () => void }) {
  const titleStyle = 'min-w-0 truncate text-start font-medium'
  if (!onEdit) return <span className={titleStyle}>{title}</span>
  return (
    <Button type="button" variant="link" className={cn(titleStyle, 'h-auto max-w-full justify-start p-0 text-current active:scale-none')}
      onClick={event => {
        event.stopPropagation()
        onEdit()
      }}>
      <span className={titleStyle}>{title}</span>
    </Button>
  )
}
