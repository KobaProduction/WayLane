import { CorePresetsPanel } from '@/features/nodes/components/core-presets-panel'
import { ComposablePresetsPanel } from '@/features/nodes/components/composable-presets-panel'
import { Button } from '@/components/ui/button'
import { useSearchParams } from 'react-router'
import { useAdmin } from '@/hooks/use-admin'
import { hasPermission } from '@/utils/rbac'
import { useTranslation } from 'react-i18next'

export default function PresetsPage() {
  const { admin } = useAdmin()
  const { t } = useTranslation()
  const [params, setParams] = useSearchParams()
  const blocks = params.get('section') === 'blocks'
  const canRead = hasPermission(admin, 'cores', 'read')
  if (!canRead) return <p role="alert" className="px-4 py-6 text-sm text-muted-foreground">{t('nodes.presets.workspace.noAccess')}</p>

  return (
    <div className="w-full space-y-3 px-4 py-2">
      <div className="flex flex-wrap gap-2 border-b pb-3" role="group" aria-label={t('nodes.presets.blocks.catalogName')}>
        <Button type="button" size="sm" aria-pressed={!blocks} variant={!blocks ? 'default' : 'outline'}
          onClick={() => setParams(current => { const next = new URLSearchParams(current); next.delete('section'); return next })}>
          {t('nodes.presets.blocks.legacyTab')}
        </Button>
        <Button type="button" size="sm" aria-pressed={blocks} variant={blocks ? 'default' : 'outline'}
          onClick={() => setParams(current => { const next = new URLSearchParams(current); next.set('section','blocks'); return next })}>
          {t('nodes.presets.blocks.tab')}
        </Button>
      </div>
      {blocks ? <ComposablePresetsPanel
        canCreate={hasPermission(admin, 'cores', 'create')}
        canUpdate={hasPermission(admin, 'cores', 'update')}
        canDelete={hasPermission(admin, 'cores', 'delete')}
      /> : <CorePresetsPanel
        canCreate={hasPermission(admin, 'cores', 'create')}
        canUpdate={hasPermission(admin, 'cores', 'update')}
        canDelete={hasPermission(admin, 'cores', 'delete')}
        canReadNodes={hasPermission(admin, 'nodes', 'read')}
      />}
    </div>
  )
}
