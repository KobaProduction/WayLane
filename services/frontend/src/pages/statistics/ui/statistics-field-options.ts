import { useTranslation } from 'react-i18next'

const stateLabels = {
  active: 'statisticsSections.active',
  disabled: 'statisticsSections.disabled',
  on_hold: 'statisticsSections.onHold',
  limited: 'statisticsSections.limited',
  expired: 'statisticsSections.expired',
} as const

export function useStatisticsStatusOptions() {
  const { t } = useTranslation()
  return [{ value: '', label: t('statisticsSections.all') },
    ...Object.entries(stateLabels).map(([value, title]) => ({ value, label: t(title) }))]
}
