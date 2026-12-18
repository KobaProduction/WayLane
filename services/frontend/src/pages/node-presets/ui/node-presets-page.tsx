import { CorePresetsPanel } from '@/widgets/core-presets'
import { ComposablePresetsPanel } from '@/widgets/core-presets'
import { Link } from 'react-router'
import { useSearchParams } from 'react-router'
import { useAdmin } from '@/entities/administrator'
import { hasPermission } from '@/entities/administrator'
import { useTranslation } from 'react-i18next'

export default function PresetsPage() {
  const { admin } = useAdmin()
  const { t } = useTranslation()
  const [params] = useSearchParams()
  const projection = params.get('section') !== 'blocks' && Boolean(params.get('preset'))
  const canRead = hasPermission(admin, 'cores', 'read')
  if (!canRead) return <p role="alert" className="px-4 py-6 text-sm text-muted-foreground">{t('nodes.presets.workspace.noAccess')}</p>

  return (
    <div className="w-full space-y-3 px-4 py-2">
      {projection && <Link className="text-sm text-primary underline" to="/nodes/presets">{t('nodes.presets.blocks.catalogName')}</Link>}
      {!projection ? <ComposablePresetsPanel
        canCreate={hasPermission(admin, 'cores', 'create')}
        canUpdate={hasPermission(admin, 'cores', 'update')}
        canDelete={hasPermission(admin, 'cores', 'delete')}
      /> : <CorePresetsPanel
        canCreate={false}
        canUpdate={hasPermission(admin, 'cores', 'update')}
        canDelete={hasPermission(admin, 'cores', 'delete')}
        canReadNodes={hasPermission(admin, 'nodes', 'read')}
      />}
    </div>
  )
}
