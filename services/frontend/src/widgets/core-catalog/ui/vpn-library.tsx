import { useState } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { MoreHorizontal } from 'lucide-react'
import { CORE_CONFIGURATIONS_PATH, useConfigurationOptions, type ConfigurationOption } from '@/entities/core-config'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Card } from '@/shared/ui/card'
import { SearchToolbar } from '@/shared/ui/search-toolbar'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'

function LibraryActions() {
  const { t } = useTranslation()
  return <div className="ms-auto flex items-center gap-2">
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="icon" variant="outline" aria-label={t('vpnLibrary.manage')}><MoreHorizontal /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {['blazecore', 'xray', 'legacy'].map(engine => <DropdownMenuItem asChild key={engine}>
          <Link to={'?engine=' + engine}>{t('vpnLibrary.' + engine)}</Link>
        </DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
  </div>
}

function LibraryRow({ item }: { item: ConfigurationOption }) {
  const { t } = useTranslation()
  const legacy = item.saved?.editor_format === 'unsupported'
  const path = legacy ? '?engine=blazecore' : CORE_CONFIGURATIONS_PATH + '/' + encodeURIComponent(item.id)
  return <TableRow>
    <TableCell className="font-medium">
      <Link className="break-all text-primary hover:underline" to={path}>{item.name}</Link>
    </TableCell>
    <TableCell>
      <div className="flex flex-wrap gap-1">
        {(item.engine === 'xray' || item.portable) && <Badge variant="outline">Xray</Badge>}
        {item.saved && <Badge variant="outline">BlazeCore</Badge>}
        {legacy && <Badge variant="secondary">{t('vpnLibrary.legacy')}</Badge>}
      </div>
    </TableCell>
    <TableCell className="text-end">{item.saved?.native_summary.listener_count ?? '—'}</TableCell>
  </TableRow>
}

export function VpnLibrary() {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const options = useConfigurationOptions()
  const rows = options.data?.filter(item => item.name.toLowerCase().includes(query.trim().toLowerCase()))
  return <section className="min-w-0 space-y-3 px-4 py-3 sm:px-6 sm:py-4" aria-label={t('serverCore.library')}>
    <SearchToolbar query={query} setQuery={setQuery} refresh={() => void options.refetch()} refreshing={options.isFetching}>
      <LibraryActions />
    </SearchToolbar>
    {options.isError && <p role="alert">{t('nodes.details.loadFailed')}</p>}
    {options.isPending && <p role="status">{t('nodes.workspace.loading')}</p>}
    {options.isSuccess && <Card className="overflow-hidden">
      <Table>
        <TableHeader><TableRow>
          <TableHead>{t('core.configuration')}</TableHead>
          <TableHead>{t('vpnLibrary.engines')}</TableHead>
          <TableHead className="text-end">{t('coreEditor.section.inbounds')}</TableHead>
        </TableRow></TableHeader>
        <TableBody>
          {rows?.map(item => <LibraryRow key={item.id} item={item} />)}
          {!rows?.length && <TableRow><TableCell colSpan={3} className="py-10 text-center text-muted-foreground">
            {t(query.trim() ? 'nodes.registryOverview.noMatches' : 'vpnLibrary.empty')}
          </TableCell></TableRow>}
        </TableBody>
      </Table>
    </Card>}
  </section>
}
