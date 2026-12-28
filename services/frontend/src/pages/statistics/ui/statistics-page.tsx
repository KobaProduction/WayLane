import type { ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router'
import { useTranslation } from 'react-i18next'
import { hasPermission, isOwner, useAdmin } from '@/entities/administrator'
import PageHeader from '@/shared/ui/page-header'
import { Separator } from '@/shared/ui/separator'
import {
  canReadStatisticsSection, defaultStatisticsPath, sectionTitles, statisticsSection,
  type ArchiveSection, type StatisticsSection,
} from '../model/statistics-sections'
import { useStatisticsModel } from '../model/use-statistics-model'
import { ArchiveReport } from './archive-statistics-views'
import { ArchivePreferences } from './archive-preferences'
import { NodeTelemetryReport } from './node-telemetry-tab'
import { TrafficRankingPanel } from './traffic-ranking-panel'

function StatisticsShell({ title, children }: { title: string; children: ReactNode }) {
  return <div className="w-full space-y-4 pb-6">
    <PageHeader title={title} /><Separator />
    <div className="space-y-4 px-3 sm:px-4">{children}</div>
  </div>
}

function StatisticsDenied() {
  const { t } = useTranslation()
  return <p role="alert" className="p-6 text-sm">{t('statisticsSections.denied')}</p>
}

function ArchiveStatistics({ section }: { section: ArchiveSection }) {
  const model = useStatisticsModel(section)
  return <ArchiveReport model={model} section={section} />
}

function NodeStatusStatistics() {
  const model = useStatisticsModel('telemetry')
  return <NodeTelemetryReport model={model} />
}

function SectionContent({ section }: { section: StatisticsSection }) {
  const { search } = useLocation()
  if (section === 'live-usage') return <TrafficRankingPanel key={search} subscription={new URLSearchParams(search).get('subscription_uuid') ?? ''} />
  if (section === 'telemetry') return <NodeStatusStatistics />
  return <ArchiveStatistics key={section} section={section} />
}

export default function Statistics() {
  const { pathname } = useLocation()
  const { admin } = useAdmin()
  const scope = { archive: isOwner(admin), telemetry: hasPermission(admin, 'nodes', 'stats') }
  const section = statisticsSection(pathname)
  if (!section) {
    const home = defaultStatisticsPath(scope)
    return home ? <Navigate to={home} replace /> : <StatisticsDenied />
  }
  if (!canReadStatisticsSection(section, scope)) return <StatisticsDenied />
  return <StatisticsShell title={sectionTitles[section]}><SectionContent section={section} /></StatisticsShell>
}

function ArchivePreferencesContent() {
  const { t } = useTranslation()
  const model = useStatisticsModel('filters')
  if (model.catalogError) return <p role="alert" className="text-sm text-destructive">{model.catalogError}</p>
  if (!model.catalogReady) return <p role="status">{t('statisticsSections.loadingArchiveCatalog')}</p>
  return <ArchivePreferences model={model} />
}

export function ArchivePreferencesPage() {
  const { admin } = useAdmin()
  if (!isOwner(admin)) return <StatisticsDenied />
  return <StatisticsShell title="statisticsSections.archiveSettings"><ArchivePreferencesContent /></StatisticsShell>
}
