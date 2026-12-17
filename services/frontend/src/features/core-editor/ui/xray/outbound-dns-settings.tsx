
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/shared/ui/accordion'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Label } from '@/shared/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Textarea } from '@/shared/ui/textarea'
import { Globe2, Plus, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { readSettings, commitSettings, OUTBOUND_SUBACCORDION_ITEM_CLASS, type OutboundSettingsProps } from './outbound-special-setting-support'

type DnsRuleRow = { action: string; qtype: string; domainText: string }
const DNS_ACTIONS = ['direct', 'hijack', 'drop', 'reject'] as const

function parseDnsRuleRows(settings: Record<string, unknown>): DnsRuleRow[] {
  const raw = settings.rules
  if (!Array.isArray(raw) || raw.length === 0) return []
  return raw.map((item): DnsRuleRow => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { action: 'hijack', qtype: '', domainText: '' }
    }
    const o = item as Record<string, unknown>
    const dom = o.domain
    let domainText = ''
    if (Array.isArray(dom)) domainText = dom.map(x => String(x)).join('\n')
    const q = o.qtype
    const qtype = q === undefined || q === null ? '' : String(q)
    const act = o.action
    const action = typeof act === 'string' && (DNS_ACTIONS as readonly string[]).includes(act) ? act : 'hijack'
    return { action, qtype, domainText }
  })
}

function buildDnsRuleObject(row: DnsRuleRow): Record<string, unknown> | null {
  const action = row.action.trim()
  if (!action) return null
  const o: Record<string, unknown> = { action }
  const qt = row.qtype.trim()
  if (qt) {
    if (/^\d+$/.test(qt)) o.qtype = Number(qt)
    else o.qtype = qt
  }
  const domains = row.domainText
    .split(/[\n,]+/)
    .map(s => s.trim())
    .filter(Boolean)
  if (domains.length > 0) o.domain = domains
  return o
}

function dnsNetwork(s: Record<string, unknown>) {
  const network = s.network ?? s.rewriteNetwork
  const first = Array.isArray(network) ? network[0] : network
  return first === 'tcp' || first === 'udp' ? first : '__preserve__'
}

function dnsRewriteValues(s: Record<string, unknown>) {
  const networkSelect = dnsNetwork(s)
  const addrRaw = s.address ?? s.rewriteAddress
  const dnsAddress = typeof addrRaw === 'string' ? addrRaw : ''
  const dnsPort = s.port ?? s.rewritePort
  const dnsPortStr = dnsPort !== undefined && dnsPort !== null ? String(dnsPort) : ''
  const userLevel = s.userLevel !== undefined && s.userLevel !== null ? String(s.userLevel) : ''
  return { networkSelect, dnsAddress, dnsPortStr, userLevel }
}

function useDnsRules(props: OutboundSettingsProps) {
  const { ob, patchOutbound } = props
  const s = readSettings(ob)
  const [ruleRows, setRuleRows] = useState<DnsRuleRow[]>(() => parseDnsRuleRows(s))

  useEffect(() => {
    setRuleRows(parseDnsRuleRows(readSettings(ob)))
  }, [ob])

  const commitDns = (next: Record<string, unknown>) => {
    commitSettings(ob, next, patchOutbound)
  }

  const syncDnsRules = (rr: DnsRuleRow[]) => {
    const base = readSettings(ob)
    const rules = rr.map(buildDnsRuleObject).filter(Boolean) as Record<string, unknown>[]
    const next = { ...base }
    if (rules.length > 0) next.rules = rules
    else delete next.rules
    commitDns(next)
  }
  return { ruleRows, setRuleRows, syncDnsRules }
}

function DnsRewriteFields({ ob, patchOutbound, t }: OutboundSettingsProps) {
  const { networkSelect, dnsAddress, dnsPortStr, userLevel } = dnsRewriteValues(readSettings(ob))
  const commitDns = (next: Record<string, unknown>) => commitSettings(ob, next, patchOutbound)
  return (
      <div className="grid w-full gap-4 sm:grid-cols-2">
        <div className="flex w-full min-w-0 flex-col gap-2">
          <Label className="text-xs font-medium">{t('coreEditor.outbound.dns.rewriteNetwork', { defaultValue: 'Rewrite transport' })}</Label>
          <Select
            dir="ltr"
            value={networkSelect}
            onValueChange={v => {
              const cur = readSettings(ob)
              const next = { ...cur }
              delete next.rewriteNetwork
              if (v === '__preserve__') delete next.network
              else next.network = v
              commitDns(next)
            }}
          >
            <SelectTrigger className="h-10 w-full min-w-0" dir="ltr">
              <SelectValue />
            </SelectTrigger>
            <SelectContent dir="ltr">
              <SelectItem value="__preserve__">{t('coreEditor.outbound.dns.rewriteNetworkPreserve', { defaultValue: 'Keep original' })}</SelectItem>
              <SelectItem value="tcp">tcp</SelectItem>
              <SelectItem value="udp">udp</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="flex w-full min-w-0 flex-col gap-2">
          <Label className="text-xs font-medium">{t('coreEditor.outbound.dns.userLevel', { defaultValue: 'User level' })}</Label>
          <Input
            type="number"
            dir="ltr"
            className="h-10 w-full min-w-0"
            placeholder="0"
            value={userLevel}
            onChange={e => {
              const v = e.target.value
              const cur = readSettings(ob)
              const next = { ...cur }
              if (v === '') delete next.userLevel
              else {
                const n = Number(v)
                next.userLevel = Number.isFinite(n) ? n : v
              }
              commitDns(next)
            }}
          />
        </div>

        <div className="flex w-full min-w-0 flex-col gap-2 sm:col-span-2">
          <Label className="text-xs font-medium">{t('coreEditor.outbound.dns.rewriteAddress', { defaultValue: 'Rewrite address' })}</Label>
          <Input
            dir="ltr"
            className="h-10 w-full min-w-0 text-xs"
            placeholder="1.1.1.1"
            value={dnsAddress}
            onChange={e => {
              const v = e.target.value
              const cur = readSettings(ob)
              const next = { ...cur }
              delete next.rewriteAddress
              if (!v.trim()) delete next.address
              else next.address = v
              commitDns(next)
            }}
          />
        </div>

        <div className="flex w-full min-w-0 flex-col gap-2 sm:col-span-2">
          <Label className="text-xs font-medium">{t('coreEditor.outbound.dns.rewritePort', { defaultValue: 'Rewrite port' })}</Label>
          <Input
            dir="ltr"
            className="h-10 w-full min-w-0 text-xs"
            placeholder="53"
            value={dnsPortStr}
            onChange={e => {
              const v = e.target.value.trim()
              const cur = readSettings(ob)
              const next = { ...cur }
              delete next.rewritePort
              if (v === '') delete next.port
              else {
                const n = Number(v)
                next.port = Number.isFinite(n) ? n : v
              }
              commitDns(next)
            }}
          />
        </div>
      </div>
  )
}

type DnsPart = { model: ReturnType<typeof useDnsRules>; t: OutboundSettingsProps['t'] }

function DnsRuleRow({ model, t, row, i }: DnsPart & { row: DnsRuleRow; i: number }) {
  const { ruleRows, setRuleRows, syncDnsRules } = model
  return (
              <div className="border-border bg-muted/15 rounded-lg border p-4 shadow-sm">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <span className="text-muted-foreground text-xs font-medium">{t('coreEditor.outbound.dns.ruleRowLabel', { index: i + 1, defaultValue: 'Rule {{index}}' })}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="text-muted-foreground hover:text-destructive h-8 w-8 shrink-0"
                    aria-label={t('coreEditor.outbound.dns.removeRule', { defaultValue: 'Remove rule' })}
                    onClick={() => {
                      const rr = ruleRows.filter((_, j) => j !== i)
                      setRuleRows(rr)
                      syncDnsRules(rr)
                    }}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <Label className="text-muted-foreground text-xs font-medium">{t('coreEditor.outbound.dns.ruleAction', { defaultValue: 'Action' })}</Label>
                    <Select
                      dir="ltr"
                      value={row.action}
                      onValueChange={v => {
                        const rr = ruleRows.map((x, j) => (j === i ? { ...x, action: v } : x))
                        setRuleRows(rr)
                        syncDnsRules(rr)
                      }}
                    >
                      <SelectTrigger className="h-10 w-full min-w-0" dir="ltr">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent dir="ltr">
                        {DNS_ACTIONS.map(a => (
                          <SelectItem key={a} value={a}>
                            {a}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <Label className="text-muted-foreground text-xs font-medium">{t('coreEditor.outbound.dns.ruleQtype', { defaultValue: 'Qtype' })}</Label>
                    <Input
                      dir="ltr"
                      className="h-10 w-full min-w-0 text-xs"
                      placeholder={t('coreEditor.outbound.dns.qtypePlaceholder', { defaultValue: 'e.g. 1 or 5-10' })}
                      value={row.qtype}
                      onChange={e => {
                        const v = e.target.value
                        const rr = ruleRows.map((x, j) => (j === i ? { ...x, qtype: v } : x))
                        setRuleRows(rr)
                        syncDnsRules(rr)
                      }}
                    />
                  </div>
                </div>
                <div className="mt-3 flex flex-col gap-1.5">
                  <Label className="text-muted-foreground text-xs font-medium">
                    {t('coreEditor.outbound.dns.ruleDomainList', {
                      defaultValue: 'Domain matchers (one per line)',
                    })}
                  </Label>
                  <Textarea
                    dir="ltr"
                    className="min-h-[88px] resize-y text-xs"
                    placeholder={t('coreEditor.outbound.dns.domainPlaceholder', {
                      defaultValue: 'geosite:cn\ndomain:example.com',
                    })}
                    value={row.domainText}
                    onChange={e => {
                      const v = e.target.value
                      const rr = ruleRows.map((x, j) => (j === i ? { ...x, domainText: v } : x))
                      setRuleRows(rr)
                      syncDnsRules(rr)
                    }}
                  />
                </div>
              </div>
  )
}

function DnsRuleAccordion({ model, t }: DnsPart) {
  const { ruleRows, setRuleRows } = model
  return (
      <Accordion type="multiple" className="!mt-0 flex w-full flex-col gap-y-3">
        <AccordionItem value="dns-rules" className={OUTBOUND_SUBACCORDION_ITEM_CLASS}>
          <AccordionTrigger>
            <div className="flex flex-wrap items-center gap-2">
              <Globe2 className="text-muted-foreground h-4 w-4 shrink-0" aria-hidden />
              <span>{t('coreEditor.outbound.dns.rulesTitle', { defaultValue: 'DNS rules' })}</span>
            </div>
          </AccordionTrigger>
          <AccordionContent className="space-y-4 px-2 pb-4">
            <p className="text-muted-foreground text-xs leading-relaxed">
              {t('coreEditor.outbound.dns.rulesHint', {
                defaultValue: 'Conditions combine with AND. Domain: same syntax as routing (one per line). Qtype: number, range string, or comma list.',
              })}
            </p>
      {ruleRows.map((row, i) => <DnsRuleRow key={i} model={model} t={t} row={row} i={i} />)}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="w-full gap-1.5"
              onClick={() => {
                const rr = [...ruleRows, { action: 'hijack', qtype: '', domainText: '' }]
                setRuleRows(rr)
              }}
            >
              <Plus className="h-4 w-4" />
              {t('coreEditor.outbound.dns.addRule', { defaultValue: 'Add rule' })}
            </Button>
          </AccordionContent>
        </AccordionItem>
      </Accordion>
  )
}

export function OutboundDnsSettings(props: OutboundSettingsProps) {
  const { t } = props
  const model = useDnsRules(props)
  return (
    <div className="flex flex-col gap-4">
      <p className="text-muted-foreground text-xs">
        {t('coreEditor.outbound.dns.blurb', {
          defaultValue: 'DNS outbound handles plaintext DNS from routing (e.g. TUN / transparent / dokodemo). Optional rewrites and ordered rules; see Xray docs for full syntax.',
        })}
      </p>
      <DnsRewriteFields {...props} />
      <DnsRuleAccordion model={model} t={t} />
    </div>
  )
}
