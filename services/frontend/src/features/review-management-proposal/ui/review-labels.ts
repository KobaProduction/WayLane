import type { TFunction } from 'i18next'
import type { Proposal } from '@/entities/management-proposal'

export function expandedCoreLabel(t: TFunction, language: string, grace: Proposal['current']) {
  const key = grace.mode === 'default' ? 'managementReview.defaultSeconds' : 'managementReview.seconds'
  return t(key, { time: grace.seconds.toLocaleString(language) })
}
