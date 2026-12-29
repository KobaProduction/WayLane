import { useTranslation } from 'react-i18next'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/shared/ui/card'
import { CompactIdentifier } from '@/shared/ui/compact-identifier'
import { Input } from '@/shared/ui/input'
import { Table, TableBody, TableCell, TableRow } from '@/shared/ui/table'
import type { useStatisticsModel } from '../model/use-statistics-model'
import { StatisticsCheck } from './statistics-fields'

type Model = ReturnType<typeof useStatisticsModel>

function ArchiveNodePreferences({ model }: { model: Model }) {
  const { t } = useTranslation()
  const { catalog, colorOf, settings, setSettings, toggleNodeExclusion } = model
  const title = t('statisticsSections.archiveNodePreferences')
  return <Card>
    <CardHeader><CardTitle>{title}</CardTitle><CardDescription>{t('statisticsSections.archiveNodePreferencesHint')}</CardDescription></CardHeader>
    <CardContent><Table aria-label={title} containerClassName="max-h-80">
      <TableBody>{catalog.nodes.map(node => <TableRow key={node.id}>
        <th scope="row" className="px-2 py-2 text-start font-medium">{node.name}</th>
        <TableCell className="w-32">
          <StatisticsCheck checked={!settings.excludedNodes.includes(node.id)} onChange={include => toggleNodeExclusion(node.id, include)}
            label={t('statisticsSections.include')} accessibleLabel={t('statisticsSections.includeNamed', { name: node.name })} />
        </TableCell>
        <TableCell className="w-16">
          <Input aria-label={t('statisticsSections.archiveColor', { name: node.name })} type="color" className="h-8 w-12 p-1"
            value={colorOf(node.id)} onChange={e => setSettings(old => ({ ...old, colors: { ...old.colors, [node.id]: e.target.value } }))} />
        </TableCell>
      </TableRow>)}</TableBody>
    </Table>{!catalog.nodes.length && <p className="text-sm text-muted-foreground">{t('statisticsSections.noRegisteredNodes')}</p>}</CardContent>
  </Card>
}

function ArchiveSubscriptionPreferences({ model }: { model: Model }) {
  const { t } = useTranslation()
  const title = t('statisticsSections.archiveSubscriptionPreferences')
  const { catalog, settings, toggleSubscriptionExclusion } = model
  return <Card>
    <CardHeader><CardTitle>{title}</CardTitle><CardDescription>{t('statisticsSections.archiveSubscriptionPreferencesHint')}</CardDescription></CardHeader>
    <CardContent><Table aria-label={title} containerClassName="max-h-80">
      <TableBody>{catalog.subscriptions.map(item => <TableRow key={item.uuid}>
        <th scope="row" className="break-all px-2 py-2 text-start font-normal"><CompactIdentifier value={item.uuid} /></th>
        <TableCell className="w-32">
          <StatisticsCheck checked={!settings.excludedSubscriptions.includes(item.uuid)}
            onChange={include => toggleSubscriptionExclusion(item.uuid, include)} label={t('statisticsSections.include')}
            accessibleLabel={t('statisticsSections.includeNamed', { name: item.uuid })} />
        </TableCell>
      </TableRow>)}</TableBody>
    </Table>{!catalog.subscriptions.length && <p className="text-sm text-muted-foreground">{t('statisticsSections.noSubscriptions')}</p>}</CardContent>
  </Card>
}

export function ArchivePreferences({ model }: { model: Model }) {
  const { t } = useTranslation()
  return <div className="space-y-3">
    <p className="text-sm text-muted-foreground">{t('statisticsSections.archiveLocalOnly')}</p>
    <div className="grid items-start gap-3 min-[1300px]:grid-cols-2">
      <ArchiveNodePreferences model={model} /><ArchiveSubscriptionPreferences model={model} />
    </div>
  </div>
}
