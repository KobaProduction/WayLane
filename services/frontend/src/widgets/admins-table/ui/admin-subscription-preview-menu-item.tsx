import { Ticket } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { DropdownMenuItem } from '@/shared/ui/dropdown-menu'
import { subscriptionOwnerPreviewHref } from '@/shared/lib/subscription-owner-location'

export function AdminSubscriptionPreviewMenuItem({ adminId }: { adminId: number | null }) {
  const { t } = useTranslation()
  if (adminId === null) return null
  return <DropdownMenuItem asChild>
    <Link to={subscriptionOwnerPreviewHref(adminId)} onClick={event => event.stopPropagation()}>
      <Ticket aria-hidden="true" className="me-2 h-4 w-4" />
      {t('adminSubscriptionPreview.view')}
    </Link>
  </DropdownMenuItem>
}
