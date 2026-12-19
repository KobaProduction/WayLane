import type { ReactNode } from 'react'
import type { ListColumn } from '@/shared/ui/list-generator'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { dateUtils } from '@/shared/lib/dateFormatter'

export function CatalogDocumentName({ name, open }: { name: string; open?: () => void }) {
  if (!open) return <span>{name}</span>
  return <Button type="button" variant="link" className="h-auto max-w-full justify-start whitespace-normal p-0 text-start text-current"
    onClick={event => { event.stopPropagation(); open() }}>{name}</Button>
}

type Translator = (key: string) => string
type Render<T> = (item: T) => ReactNode

/** The catalog shell is shared; each adapter owns its resource ID and metadata. */
export function catalogIdentityColumn<T>(t: Translator, identity: Render<T>, engine: Render<T>): ListColumn<T> {
  const grid = 'grid min-w-0 grid-cols-1 gap-1 md:grid-cols-[minmax(0,1fr)_120px] md:gap-2'
  return {
    id: 'name', width: 'minmax(0, 1fr)',
    header: <div className={grid}><span>{t('name')}</span><span className="hidden md:block">{t('nodes.infrastructure.configurationType')}</span></div>,
    cell: item => <div className={grid}><div className="min-w-0 break-words font-medium">{identity(item)}</div>
      <Badge variant="outline" className="w-fit">{engine(item)}</Badge></div>,
  }
}

export function catalogCreatedColumn<T>(t: Translator, timestamp: (item: T) => string | null | undefined): ListColumn<T> {
  return {
    id: 'created', header: t('createdAt'), width: 'minmax(9rem, 11rem)', hideOnMobile: true,
    cell: item => {
      const value = timestamp(item)
      if (!value || !dateUtils.isValidDate(value)) return <span>—</span>
      return <time dateTime={value} dir="ltr" className="text-xs tabular-nums text-muted-foreground">{dateUtils.formatDate(value)}</time>
    },
  }
}
