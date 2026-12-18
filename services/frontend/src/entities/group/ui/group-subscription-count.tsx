import { useTranslation } from 'react-i18next'

interface GroupCountFields {
  /** Additive wire field; reject absent or unknown values during a mixed-version rollout. */
  count_scope?: unknown
  total_users?: number
}

export function GroupSubscriptionCount({ group }: { group: GroupCountFields }) {
  const { t, i18n } = useTranslation()
  const scope = group.count_scope
  const available = scope === 'all' || scope === 'own'
  if (!available || group.total_users == null) {
    const unavailable = t('groupCatalog.subscriptionCountUnavailable')
    return <span title={unavailable}><span className="sr-only">{unavailable}</span><span aria-hidden="true">—</span></span>
  }
  const count = group.total_users.toLocaleString(i18n.resolvedLanguage)
  return <span>{count}{scope === 'own' ? ` (${t('groupCatalog.subscriptionCountVisible')})` : null}</span>
}
