import { useTranslation } from 'react-i18next'
import { Badge } from '@/shared/ui/badge'

export function GroupInbounds({ tags = [], full }: { tags?: string[] | null; full?: boolean }) {
  const { t } = useTranslation()
  const names = tags ?? []
  const visible = full ? names : names.slice(0, 2)
  return <div className="flex min-w-0 flex-wrap items-center gap-1 text-xs" role="group" aria-label={t('inboundTags')}>
    {!names.length && <span className="text-muted-foreground">{t('groupInbounds.none')}</span>}
    {visible.map(tag => <Badge key={tag} variant="secondary" className="max-w-full">
      <bdi dir="ltr" className="truncate" title={tag}>{tag}</bdi>
    </Badge>)}
    {names.length > visible.length && <span className="text-muted-foreground">+{names.length - visible.length}</span>}
  </div>
}
