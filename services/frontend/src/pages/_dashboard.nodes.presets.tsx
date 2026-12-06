import { CorePresetsPanel } from '@/features/nodes/components/core-presets-panel'
import { useAdmin } from '@/hooks/use-admin'
import { hasPermission } from '@/utils/rbac'
import { useTranslation } from 'react-i18next'

export default function XrayPresetsPage() {
  const { admin } = useAdmin()
  const { t } = useTranslation()
  const canRead = hasPermission(admin, 'cores', 'read')
  if (!canRead) return <p role="alert" className="px-4 py-6 text-sm text-muted-foreground">{t('nodes.presets.workspace.noAccess')}</p>

  return (
    <div className="w-full space-y-3 px-4 py-2">
      <CorePresetsPanel
        canCreate={hasPermission(admin, 'cores', 'create')}
        canUpdate={hasPermission(admin, 'cores', 'update')}
        canDelete={hasPermission(admin, 'cores', 'delete')}
        canReadNodes={hasPermission(admin, 'nodes', 'read')}
      />
    </div>
  )
}
