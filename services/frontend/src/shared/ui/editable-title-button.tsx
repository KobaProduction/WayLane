import { cn } from '@/shared/lib/utils'

export function EditableTitleButton({ title, onEdit }: { title: string; onEdit?: () => void }) {
  const titleStyle = 'min-w-0 truncate text-start font-medium'
  if (!onEdit) return <span className={titleStyle}>{title}</span>
  return (
    <button type="button" className={cn(titleStyle, 'focus-visible:ring-ring rounded-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset')}
      onClick={event => {
        event.stopPropagation()
        onEdit()
      }}>
      {title}
    </button>
  )
}
