import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { useAdmin } from '@/entities/administrator'
import { useReviewCapability } from '@/entities/management-proposal'
import { CORE_CONFIGURATIONS_PATH } from '@/entities/core-config'
import { Button } from '@/shared/ui/button'
import { CoreCatalog } from '@/widgets/core-catalog'

export default function CoreCatalogPage() {
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const owner = admin?.role?.is_owner === true
  const capability = useReviewCapability(owner)
  return <>
    {owner && capability.data?.proposal_review && <div className="px-4 pt-3">
      <Button asChild size="sm" variant="outline"><Link to={CORE_CONFIGURATIONS_PATH + '/approvals'}>{t('managementReview.title')}</Link></Button>
    </div>}
    <CoreCatalog />
  </>
}
