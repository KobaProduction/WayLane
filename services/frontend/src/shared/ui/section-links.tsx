import type { LucideIcon } from 'lucide-react'
import { Link } from 'react-router'
import { cn } from '@/shared/lib/utils'

type SectionLink = { to: string; label: string; icon: LucideIcon; active: boolean; visible: boolean }

export function SectionLinks({ label, items }: { label: string; items: SectionLink[] }) {
  const links = items.filter(item => item.visible)
  if (links.length < 2) return null
  return <nav aria-label={label} className="flex min-w-0 gap-1 overflow-x-auto border-b">
    {links.map(({ to, label, icon: Icon, active }) => <Link key={to} to={to} aria-current={active ? 'page' : undefined}
      className={cn('inline-flex shrink-0 items-center gap-1.5 border-b-2 px-2 py-2 text-sm font-medium transition-colors sm:px-3',
        active ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')}>
      <Icon aria-hidden="true" className="hidden size-4 sm:block" />{label}
    </Link>)}
  </nav>
}
