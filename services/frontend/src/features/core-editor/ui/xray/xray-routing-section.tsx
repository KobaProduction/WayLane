import { SectionAddButton } from '../shared/section-add-button'

import { AlertDialog, AlertDialogAction, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { CoreEditorDataTable } from '../shared/core-editor-data-table'
import { RoutingTopologyOverview } from './routing-topology-overview'
import { routingRuleAsRecord, useXrayRoutingEditor, type XrayRoutingEditor } from '../../model/use-xray-routing-editor'
import { XrayRoutingRuleDialog } from './xray-routing-rule-dialog'
import type { RoutingRule } from '@waylane/xray-config-kit'
import type { ColumnDef } from '@tanstack/react-table'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

function routingRuleDomainSummary(r: RoutingRule): string {
  const o = routingRuleAsRecord(r)
  const domains = o.domains
  if (Array.isArray(domains) && domains.length > 0) {
    const parts = domains.map(d => String(d))
    return parts.length > 2 ? `${parts.slice(0, 2).join(', ')} (+${parts.length - 2})` : parts.join(', ')
  }
  const domain = o.domain
  if (domain !== undefined && domain !== null && String(domain).trim() !== '') {
    return String(domain)
  }
  return ''
}

function routingRulePortLabel(r: RoutingRule): string {
  const o = routingRuleAsRecord(r)
  const port = o.port ?? o.sourcePort
  if (port === undefined || port === null) return ''
  if (typeof port === 'object') {
    try {
      return JSON.stringify(port)
    } catch {
      return String(port)
    }
  }
  return String(port)
}

function stringifyRoute(rule: RoutingRule) {
  try {
    return JSON.stringify(rule)
  } catch {
    return String(rule)
  }
}

const primarySearchFields = ['outboundTag', 'balancerTag', 'inboundTag', 'sourceTag', 'network', 'protocol', 'user', 'ip']
const optionalSearchFields = ['domain', 'geosite', 'geoip', 'processName', 'domainMatcher']

function routingRuleSearchHaystack(rule: RoutingRule) {
  const values = routingRuleAsRecord(rule)
  const parts = primarySearchFields.map(key => String(values[key] ?? ''))
  parts.push(routingRulePortLabel(rule), String(values.source ?? ''), String(values.attrs ?? ''))
  if (Array.isArray(values.domains)) parts.push(...values.domains.map(String))
  for (const key of optionalSearchFields) {
    if (values[key] != null) parts.push(String(values[key]))
  }
  parts.push(stringifyRoute(rule))
  return parts.join(' ')
}

type Text = ReturnType<typeof useTranslation>['t']
type RuleColumn = ColumnDef<RoutingRule, unknown>

function targetColumns(t: Text): RuleColumn[] {
  return [
    { id: 'index', header: '#', cell: ({ row }) => row.index + 1 },
    inboundColumn(t),
    {
      id: 'outbound',
      header: () => t('coreEditor.routing.outbound', { defaultValue: 'Outbound' }),
      cell: ({ row }) => <span className="text-xs">{row.original.outboundTag ?? '—'}</span>,
    },
    {
      id: 'balancer',
      header: () => t('coreEditor.routing.balancer', { defaultValue: 'Balancer' }),
      cell: ({ row }) => <span className="text-xs">{row.original.balancerTag ?? '—'}</span>,
    },
  ]
}

function inboundColumn(t: Text): RuleColumn {
  return {
    id: 'inbound',
    header: () => t('coreEditor.routing.inbound', { defaultValue: 'Inbound' }),
    cell: ({ row }) => {
      const tag = routingRuleAsRecord(row.original).inboundTag
      return <span className="text-xs">{tag != null && String(tag) !== '' ? String(tag) : '—'}</span>
    },
  }
}

function DomainCell({ rule }: { rule: RoutingRule }) {
  const summary = routingRuleDomainSummary(rule)
  return <span className="line-clamp-2 max-w-56 min-w-0 text-xs" title={summary || undefined}>{summary || '—'}</span>
}

function matchColumns(t: Text): RuleColumn[] {
  return [
    {
      id: 'domain',
      header: () => t('coreEditor.routing.domain', { defaultValue: 'Domain / rule' }),
      cell: ({ row }) => <DomainCell rule={row.original} />,
    },
    {
      id: 'port',
      header: () => t('coreEditor.routing.port', { defaultValue: 'Port' }),
      cell: ({ row }) => <span className="text-xs">{routingRulePortLabel(row.original) || '—'}</span>,
    },
  ]
}

function RoutingRulesTable({ editor }: { editor: XrayRoutingEditor }) {
  const { t } = useTranslation()
  const columns = useMemo(() => [...targetColumns(t), ...matchColumns(t)], [t])
  return (
    <CoreEditorDataTable
      columns={columns}
      data={editor.rules}
      validationCollection="routing/rules"
      toolbarActions={<SectionAddButton label="coreEditor.routing.addRule" onClick={editor.beginAddRule} />}
      getSearchableText={routingRuleSearchHaystack}
      searchPlaceholder={t('coreEditor.routing.searchPlaceholder', {
        defaultValue: 'Search by tags, domain, port, network…',
      })}
      bulkDeleteTitle={t('coreEditor.routing.bulkDeleteTitle', {
        defaultValue: 'Remove selected routing rules',
      })}
      emptyLabel={t('coreEditor.routing.emptyRules', { defaultValue: 'No routing rules' })}
      getRowId={(_, i) => String(i)}
      onRowClick={(_row, index) => editor.editAt(index)}
      onRemoveRow={editor.removeAt}
      onBulkRemove={editor.removeMany}
      enableReorder
      onReorder={editor.reorder}
    />
  )
}

function FinishCurrentRule({ editor }: { editor: XrayRoutingEditor }) {
  const { t } = useTranslation()
  const dir = useDirDetection()
  const { blockAddWhileDraftOpen, setBlockAddWhileDraftOpen } = editor
  return (
    <AlertDialog open={blockAddWhileDraftOpen} onOpenChange={setBlockAddWhileDraftOpen}>
      <AlertDialogContent dir={dir}>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('coreEditor.routing.finishCurrentTitle', { defaultValue: 'Finish the current rule first' })}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('coreEditor.routing.finishCurrentDescription', {
              defaultValue: 'Add it to the list, or close the dialog and discard the draft, before starting another rule.',
            })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogAction type="button" className="sm:min-w-[88px]" onClick={() => setBlockAddWhileDraftOpen(false)}>
            {t('close', { defaultValue: 'Close' })}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function XrayRoutingSection() {
  const editor = useXrayRoutingEditor()
  const { profile } = editor
  if (!profile) return null
  return (
    <div className="space-y-6">
      <RoutingTopologyOverview profile={profile} section="routing" />
      <RoutingRulesTable editor={editor} />
      <XrayRoutingRuleDialog editor={editor} />
      <FinishCurrentRule editor={editor} />
    </div>
  )
}
