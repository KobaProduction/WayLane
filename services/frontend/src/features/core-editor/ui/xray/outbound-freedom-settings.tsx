
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/shared/ui/accordion'
import { Alert, AlertDescription } from '@/shared/ui/alert'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Label } from '@/shared/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Textarea } from '@/shared/ui/textarea'
import { AlertTriangle, ListOrdered, Plus, Radio, Scissors, Trash2 } from 'lucide-react'
import { readSettings, OUTBOUND_SUBACCORDION_ITEM_CLASS, type OutboundSettingsProps } from './outbound-special-setting-support'

import { FREEDOM_DOMAIN_STRATEGIES, useFreedomFields, type NoiseRow, type FinalRuleRow } from './outbound-freedom-model'

type FreedomPart = { props: OutboundSettingsProps; model: ReturnType<typeof useFreedomFields> }
function FreedomBasics({ props, model }: FreedomPart) {
  const { ob, t } = props
  const { domainStrategy, proxyProtocol, redirect, userLevel, commitFreedom } = model
  return (
      <div className="grid w-full gap-4 sm:grid-cols-2">
        <div className="flex w-full min-w-0 flex-col gap-2">
          <Label className="text-xs font-medium">{t('coreEditor.outbound.freedom.domainStrategy', { defaultValue: 'Domain strategy' })}</Label>
          <Select
            dir="ltr"
            value={domainStrategy}
            onValueChange={v => {
              const cur = readSettings(ob)
              const next = { ...cur }
              next.domainStrategy = v
              commitFreedom(next)
            }}
          >
            <SelectTrigger className="h-10 w-full min-w-0" dir="ltr">
              <SelectValue />
            </SelectTrigger>
            <SelectContent dir="ltr">
              {FREEDOM_DOMAIN_STRATEGIES.map(ds => (
                <SelectItem key={ds} value={ds}>
                  {ds}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex w-full min-w-0 flex-col gap-2">
          <Label className="text-xs font-medium">{t('coreEditor.outbound.freedom.proxyProtocol', { defaultValue: 'PROXY protocol' })}</Label>
          <Select
            dir="ltr"
            value={proxyProtocol}
            onValueChange={v => {
              const cur = readSettings(ob)
              const next = { ...cur }
              if (v === '0') delete next.proxyProtocol
              else next.proxyProtocol = Number(v)
              commitFreedom(next)
            }}
          >
            <SelectTrigger className="h-10 w-full min-w-0" dir="ltr">
              <SelectValue />
            </SelectTrigger>
            <SelectContent dir="ltr">
              <SelectItem value="0">{t('coreEditor.outbound.freedom.proxyProtocolOff', { defaultValue: 'Off (0)' })}</SelectItem>
              <SelectItem value="1">v1</SelectItem>
              <SelectItem value="2">v2</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="flex w-full min-w-0 flex-col gap-2 sm:col-span-2">
          <Label className="text-xs font-medium">{t('coreEditor.outbound.freedom.redirect', { defaultValue: 'Redirect' })}</Label>
          <Input
            dir="ltr"
            className="h-10 w-full min-w-0 text-xs"
            placeholder="127.0.0.1:3366 or :443"
            value={redirect}
            onChange={e => {
              const v = e.target.value
              const cur = readSettings(ob)
              const next = { ...cur }
              if (!v.trim()) delete next.redirect
              else next.redirect = v
              commitFreedom(next)
            }}
          />
        </div>

        <div className="flex w-full min-w-0 flex-col gap-2 sm:col-span-2">
          <Label className="text-xs font-medium">{t('coreEditor.outbound.freedom.userLevel', { defaultValue: 'User level' })}</Label>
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
              commitFreedom(next)
            }}
          />
        </div>
      </div>
  )
}

function FreedomFragments({ props, model }: FreedomPart) {
  const { ob, t } = props
  const { fragPackets, fragLength, fragInterval, commitFreedom } = model
  return (
        <AccordionItem value="fragment" className={OUTBOUND_SUBACCORDION_ITEM_CLASS}>
          <AccordionTrigger>
            <div className="flex flex-wrap items-center gap-2">
              <Scissors className="text-muted-foreground h-4 w-4 shrink-0" aria-hidden />
              <span>{t('coreEditor.outbound.freedom.fragmentTitle', { defaultValue: 'TCP fragment' })}</span>
            </div>
          </AccordionTrigger>
          <AccordionContent className="space-y-3 px-2 pb-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="flex flex-col gap-1.5">
                <Label className="text-muted-foreground text-xs">{t('coreEditor.outbound.freedom.fragmentPackets', { defaultValue: 'Packets' })}</Label>
                <Input
                  dir="ltr"
                  className="h-9 text-xs"
                  placeholder="tlshello"
                  value={fragPackets}
                  onChange={e => {
                    const v = e.target.value
                    const cur = readSettings(ob)
                    const next = { ...cur }
                    const f = {
                      ...(typeof next.fragment === 'object' && next.fragment && !Array.isArray(next.fragment) ? (next.fragment as object) : {}),
                    } as Record<string, unknown>
                    if (!v.trim() && !String(f.length ?? '').trim() && !String(f.interval ?? '').trim()) delete next.fragment
                    else {
                      f.packets = v || undefined
                      next.fragment = f
                    }
                    commitFreedom(next)
                  }}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label className="text-muted-foreground text-xs">{t('coreEditor.outbound.freedom.fragmentLength', { defaultValue: 'Length (bytes)' })}</Label>
                <Input
                  dir="ltr"
                  className="h-9 text-xs"
                  placeholder="100-200"
                  value={fragLength}
                  onChange={e => {
                    const v = e.target.value
                    const cur = readSettings(ob)
                    const next = { ...cur }
                    const prev = (typeof next.fragment === 'object' && next.fragment && !Array.isArray(next.fragment) ? next.fragment : {}) as Record<string, unknown>
                    const f = { ...prev, length: v || undefined } as Record<string, unknown>
                    if (!String(f.packets ?? '').trim() && !v.trim() && !String(f.interval ?? '').trim()) delete next.fragment
                    else next.fragment = f
                    commitFreedom(next)
                  }}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label className="text-muted-foreground text-xs">{t('coreEditor.outbound.freedom.fragmentInterval', { defaultValue: 'Interval (ms)' })}</Label>
                <Input
                  dir="ltr"
                  className="h-9 text-xs"
                  placeholder="10-20"
                  value={fragInterval}
                  onChange={e => {
                    const v = e.target.value
                    const cur = readSettings(ob)
                    const next = { ...cur }
                    const prev = (typeof next.fragment === 'object' && next.fragment && !Array.isArray(next.fragment) ? next.fragment : {}) as Record<string, unknown>
                    const f = { ...prev, interval: v || undefined } as Record<string, unknown>
                    if (!String(f.packets ?? '').trim() && !String(f.length ?? '').trim() && !v.trim()) delete next.fragment
                    else next.fragment = f
                    commitFreedom(next)
                  }}
                />
              </div>
            </div>
          </AccordionContent>
        </AccordionItem>
  )
}

function FreedomNoiseRow({ props, model, row, i }: FreedomPart & { row: NoiseRow; i: number }) {
  const { t } = props
  const { noiseRows, ruleRows, setNoiseRows, syncNoisesAndRules } = model
  return (
              <div className="border-border bg-muted/15 rounded-lg border p-4 shadow-sm">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <span className="text-muted-foreground text-xs font-medium">{t('coreEditor.outbound.freedom.noiseRowLabel', { index: i + 1, defaultValue: 'Noise {{index}}' })}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="text-muted-foreground hover:text-destructive h-8 w-8 shrink-0"
                    aria-label={t('coreEditor.outbound.freedom.removeNoise', { defaultValue: 'Remove noise' })}
                    onClick={() => {
                      const nr = noiseRows.filter((_, j) => j !== i)
                      setNoiseRows(nr)
                      syncNoisesAndRules(nr, ruleRows)
                    }}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-12 sm:items-end">
                  <div className="flex flex-col gap-1.5 sm:col-span-3">
                    <Label className="text-muted-foreground text-xs font-medium">{t('coreEditor.outbound.freedom.noiseType', { defaultValue: 'Type' })}</Label>
                    <Select
                      dir="ltr"
                      value={row.type || 'rand'}
                      onValueChange={v => {
                        const nr = noiseRows.map((x, j) => (j === i ? { ...x, type: v } : x))
                        setNoiseRows(nr)
                        syncNoisesAndRules(nr, ruleRows)
                      }}
                    >
                      <SelectTrigger className="h-10" dir="ltr">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent dir="ltr">
                        <SelectItem value="rand">rand</SelectItem>
                        <SelectItem value="str">str</SelectItem>
                        <SelectItem value="base64">base64</SelectItem>
                        <SelectItem value="hex">hex</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex min-w-0 flex-col gap-1.5 sm:col-span-6">
                    <Label className="text-muted-foreground text-xs font-medium">{t('coreEditor.outbound.freedom.noisePacket', { defaultValue: 'Packet' })}</Label>
                    <Input
                      dir="ltr"
                      className="h-10 text-xs"
                      placeholder={t('coreEditor.outbound.freedom.noisePacketHint', {
                        defaultValue: 'Length, text, base64, or hex (see docs)',
                      })}
                      value={row.packet}
                      onChange={e => {
                        const v = e.target.value
                        const nr = noiseRows.map((x, j) => (j === i ? { ...x, packet: v } : x))
                        setNoiseRows(nr)
                        syncNoisesAndRules(nr, ruleRows)
                      }}
                    />
                  </div>
                  <div className="flex flex-col gap-1.5 sm:col-span-3">
                    <Label className="text-muted-foreground text-xs font-medium">{t('coreEditor.outbound.freedom.noiseDelay', { defaultValue: 'Delay (ms)' })}</Label>
                    <Input
                      dir="ltr"
                      className="h-10 text-xs"
                      placeholder="10-16"
                      value={row.delay}
                      onChange={e => {
                        const v = e.target.value
                        const nr = noiseRows.map((x, j) => (j === i ? { ...x, delay: v } : x))
                        setNoiseRows(nr)
                        syncNoisesAndRules(nr, ruleRows)
                      }}
                    />
                  </div>
                </div>
              </div>
  )
}

function FreedomNoiseList({ props, model }: FreedomPart) {
  const { t } = props
  const { noiseRows, setNoiseRows } = model
  return (
        <AccordionItem value="noises" className={OUTBOUND_SUBACCORDION_ITEM_CLASS}>
          <AccordionTrigger>
            <div className="flex flex-wrap items-center gap-2">
              <Radio className="text-muted-foreground h-4 w-4 shrink-0" aria-hidden />
              <span>{t('coreEditor.outbound.freedom.noisesTitle', { defaultValue: 'UDP noises' })}</span>
            </div>
          </AccordionTrigger>
          <AccordionContent className="space-y-4 px-2 pb-4">
      {noiseRows.map((row, i) => <FreedomNoiseRow key={i} props={props} model={model} row={row} i={i} />)}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="w-full gap-1.5"
              onClick={() => {
                const nr = [...noiseRows, { type: 'rand', packet: '', delay: '' }]
                setNoiseRows(nr)
              }}
            >
              <Plus className="h-4 w-4" />
              {t('coreEditor.outbound.freedom.addNoise', { defaultValue: 'Add noise' })}
            </Button>
          </AccordionContent>
        </AccordionItem>
  )
}

function FreedomRuleRow({ props, model, row, i }: FreedomPart & { row: FinalRuleRow; i: number }) {
  const { t } = props
  const { noiseRows, ruleRows, setRuleRows, syncNoisesAndRules } = model
  const update = (patch: Partial<FinalRuleRow>) => {
    const next = ruleRows.map((rule, index) => index === i ? { ...rule, ...patch } : rule)
    setRuleRows(next)
    syncNoisesAndRules(noiseRows, next)
  }
  return (
              <div className="border-border bg-muted/15 rounded-lg border p-4 shadow-sm">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <span className="text-muted-foreground text-xs font-medium">{t('coreEditor.outbound.freedom.ruleRowLabel', { index: i + 1, defaultValue: 'Rule {{index}}' })}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="text-muted-foreground hover:text-destructive h-8 w-8 shrink-0"
                    aria-label={t('coreEditor.outbound.freedom.removeRule', { defaultValue: 'Remove rule' })}
                    onClick={() => {
                      const rr = ruleRows.filter((_, j) => j !== i)
                      setRuleRows(rr)
                      syncNoisesAndRules(noiseRows, rr)
                    }}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <Label className="text-muted-foreground text-xs font-medium">{t('coreEditor.outbound.freedom.ruleAction', { defaultValue: 'Action' })}</Label>
                    <Select
                      dir="ltr"
                      value={row.action}
                      onValueChange={value => update({ action: value as 'allow' | 'block' })}
                    >
                      <SelectTrigger className="h-10" dir="ltr">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent dir="ltr">
                        <SelectItem value="allow">allow</SelectItem>
                        <SelectItem value="block">block</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <Label className="text-muted-foreground text-xs font-medium">{t('coreEditor.outbound.freedom.ruleNetwork', { defaultValue: 'Network' })}</Label>
                    <Input
                      dir="ltr"
                      className="h-10 w-full min-w-0 text-xs"
                      placeholder="tcp, udp, tcp,udp"
                      value={row.network}
                      onChange={event => update({ network: event.target.value })}
                    />
                  </div>
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <Label className="text-muted-foreground text-xs font-medium">{t('coreEditor.outbound.freedom.rulePort', { defaultValue: 'Port' })}</Label>
                    <Input
                      dir="ltr"
                      className="h-10 w-full min-w-0 text-xs"
                      placeholder="22, 443"
                      value={row.port}
                      onChange={event => update({ port: event.target.value })}
                    />
                  </div>
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <Label className="text-muted-foreground text-xs font-medium">{t('coreEditor.outbound.freedom.ruleBlockDelay', { defaultValue: 'Block delay (s)' })}</Label>
                    <Input
                      dir="ltr"
                      className="h-10 w-full min-w-0 text-xs"
                      placeholder="30 or 30-90"
                      value={row.blockDelay}
                      onChange={event => update({ blockDelay: event.target.value })}
                    />
                  </div>
                </div>

                <div className="mt-3 flex flex-col gap-1.5">
                  <Label className="text-muted-foreground text-xs font-medium">{t('coreEditor.outbound.freedom.ruleIpList', { defaultValue: 'IP / CIDR / geoip' })}</Label>
                  <Textarea
                    dir="ltr"
                    className="min-h-[72px] resize-y text-xs"
                    placeholder={'10.0.0.0/8\ngeoip:cn'}
                    value={row.ipText}
                    onChange={event => update({ ipText: event.target.value })}
                  />
                </div>
              </div>
  )
}

function FreedomRulesList({ props, model }: FreedomPart) {
  const { t } = props
  const { ruleRows, setRuleRows } = model
  return (
        <AccordionItem value="finalRules" className={OUTBOUND_SUBACCORDION_ITEM_CLASS}>
          <AccordionTrigger>
            <div className="flex flex-wrap items-center gap-2">
              <ListOrdered className="text-muted-foreground h-4 w-4 shrink-0" aria-hidden />
              <span>{t('coreEditor.outbound.freedom.finalRulesTitle', { defaultValue: 'Final rules' })}</span>
            </div>
          </AccordionTrigger>
          <AccordionContent className="space-y-4 px-2 pb-4">
            <p className="text-muted-foreground text-xs leading-relaxed">
              {t('coreEditor.outbound.freedom.finalRulesHint', {
                defaultValue: 'Rules are matched in order (AND across fields). IP list: one CIDR or geoip tag per line.',
              })}
            </p>
      {ruleRows.map((row, i) => <FreedomRuleRow key={i} props={props} model={model} row={row} i={i} />)}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="w-full gap-1.5"
              onClick={() => {
                const rr = [...ruleRows, { action: 'block' as const, network: '', port: '', ipText: '', blockDelay: '' }]
                setRuleRows(rr)
              }}
            >
              <Plus className="h-4 w-4" />
              {t('coreEditor.outbound.freedom.addRule', { defaultValue: 'Add rule' })}
            </Button>
          </AccordionContent>
        </AccordionItem>
  )
}

export function OutboundFreedomSettings(props: OutboundSettingsProps) {
  const { t } = props
  const model = useFreedomFields(props)
  const { fragPackets, fragLength, fragInterval, noiseRows } = model
  const hasFragmentPopulated = Boolean(fragPackets.trim() || fragLength.trim() || fragInterval.trim())
  const hasNoisePopulated = noiseRows.some(row => row.packet.trim() || row.delay.trim())
  const showFragmentNoiseDeprecatedWarning = hasFragmentPopulated || hasNoisePopulated

  return (
    <div className="flex flex-col gap-4">
      <p className="text-muted-foreground text-xs">
        {t('coreEditor.outbound.freedom.blurb', {
          defaultValue: 'Freedom forwards traffic as-is. Fragment, noises, and final rules are optional; use JSON tab for edge cases.',
        })}
      </p>

      {showFragmentNoiseDeprecatedWarning && (
        <Alert className="border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-100">
          <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" />
          <AlertDescription className="text-xs sm:text-sm">
            {t('coreEditor.outbound.freedom.fragmentNoiseDeprecated', {
              defaultValue: '`noise` and `fragment` are being removed in newer versions — use `finalMask` instead.',
            })}
          </AlertDescription>
        </Alert>
      )}
      <FreedomBasics props={props} model={model} />
      <Accordion type="multiple" className="!mt-0 flex w-full flex-col gap-y-3">
        <FreedomFragments props={props} model={model} />
        <FreedomNoiseList props={props} model={model} />
        <FreedomRulesList props={props} model={model} />
      </Accordion>
    </div>
  )
}
