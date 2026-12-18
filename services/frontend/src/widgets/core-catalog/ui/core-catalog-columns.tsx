import type { ReactNode } from 'react'
import type { ListColumn } from '@/shared/ui/list-generator'

type Translator = (key: string) => string
type Render<T> = (item: T) => ReactNode

/** The catalog shell is shared; each adapter owns its resource ID and metadata. */
export function catalogIdentityColumn<T>(t: Translator, identity: Render<T>, engine: Render<T>): ListColumn<T> {
  const grid = 'grid min-w-0 grid-cols-1 gap-1 md:grid-cols-[minmax(0,1fr)_120px] md:gap-2'
  return {
    id: 'name', width: 'minmax(0, 1fr)',
    header: <div className={grid}><span>{t('name')}</span><span className="hidden md:block">{t('nodes.infrastructure.configurationType')}</span></div>,
    cell: item => <div className={grid}><div className="min-w-0 break-words font-medium">{identity(item)}</div>
      <span className="text-xs text-muted-foreground md:text-sm">{engine(item)}</span></div>,
  }
}
