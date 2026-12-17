
import { Button } from '@/shared/ui/button'
import { StringArrayPopoverInput } from '@/shared/ui/string-array-popover-input'
import { Input } from '@/shared/ui/input'
import { WireGuardPresharedKeyInput } from '../shared/wireguard-psk-input'
import { Label } from '@/shared/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import {
  applyWireguardKernelTunChoice,
  applyWireguardOutboundReservedInput,
  WIREGUARD_OUTBOUND_LEGACY_FIELDS,
  wireguardKernelTunChoice,
  type WireguardKernelTunChoice,
  wireguardOutboundIssueMessage,
  wireguardOutboundSettingsIssues,
} from '../../lib/wireguard-outbound-settings'
import { formatWireguardReserved, parseWireguardReservedInput, wireguardReservedBytes, wireguardReservedInputMatches } from '../../lib/wireguard-xray-fields'
import { Plus, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { readSettings, commitSettings, type OutboundSettingsProps } from './outbound-special-setting-support'

type WireGuardPeerRow = {
  publicKey: string
  preSharedKey?: string
  endpoint?: string
  keepAlive?: number | string
  allowedIPs: string[]
}

function optionalText(value: unknown) {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

function displayNumber(value: unknown) {
  return value == null ? '' : String(value)
}

function trimmedStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.map(entry => String(entry).trim()).filter(Boolean) : []
}

function readPeerRow(item: unknown): WireGuardPeerRow {
  const peer = item && typeof item === 'object' && !Array.isArray(item) ? item as Record<string, unknown> : {}
  return {
    publicKey: typeof peer.publicKey === 'string' ? peer.publicKey : '',
    preSharedKey: optionalText(peer.preSharedKey),
    endpoint: optionalText(peer.endpoint),
    keepAlive: peer.keepAlive == null ? undefined : String(peer.keepAlive),
    allowedIPs: trimmedStrings(peer.allowedIPs),
  }
}

function peerSettings(peer: WireGuardPeerRow) {
  const row: Record<string, unknown> = { publicKey: peer.publicKey }
  if (peer.preSharedKey && peer.preSharedKey.trim()) row.preSharedKey = peer.preSharedKey
  if (peer.endpoint && peer.endpoint.trim()) row.endpoint = peer.endpoint
  if (peer.keepAlive !== undefined && String(peer.keepAlive).trim() !== '') {
    const n = Number(peer.keepAlive)
    row.keepAlive = Number.isFinite(n) ? Math.trunc(n) : peer.keepAlive
  }
  if (peer.allowedIPs.length > 0) row.allowedIPs = peer.allowedIPs
  return row
}

function parseNumberSetting(value: string) {
  const trimmed = value.trim()
  if (trimmed === '') return undefined
  const n = Number(trimmed)
  return Number.isFinite(n) ? Math.trunc(n) : undefined
}

function wireGuardDns(s: Record<string, unknown>) {
  if (Array.isArray(s.remoteDNS)) return trimmedStrings(s.remoteDNS)
  const value = optionalText(s.remoteDNS) ?? optionalText(s.DNS)
  return value ? [value.trim()] : []
}

function wireGuardValues(s: Record<string, unknown>) {
  const secretKey = typeof s.secretKey === 'string' ? s.secretKey : ''
  const addresses = trimmedStrings(s.address)
  const domainStrategy = optionalText(s.domainStrategy) ?? '__default__'
  const dnsServers = wireGuardDns(s)
  const dnsIssue = wireguardOutboundSettingsIssues(s).find(issue => issue.field === 'remoteDNS')
  return {
    secretKey, addresses, domainStrategy, dnsServers, dnsIssue,
    mtu: displayNumber(s.mtu), workers: displayNumber(s.workers), kernelTunChoice: wireguardKernelTunChoice(s),
  }
}

function useWireGuardReserved({ ob }: OutboundSettingsProps) {
  const s = readSettings(ob)
  const [reservedText, setReservedText] = useState(() => formatWireguardReserved(s.reserved))

  useEffect(() => {
    const current = readSettings(ob).reserved
    setReservedText(prev => (wireguardReservedInputMatches(prev, current) ? prev : formatWireguardReserved(current)))
  }, [ob])

  // A stored value Xray cannot read (for example the string "1,2,3") blocks Modify even when its text parses.
  const reservedInvalid = !parseWireguardReservedInput(reservedText).ok || wireguardReservedBytes(s.reserved) === null

  return { reservedText, setReservedText, reservedInvalid }
}

function useWireGuardFields(props: OutboundSettingsProps) {
  const { ob, patchOutbound } = props
  const s = readSettings(ob)
  const reserved = useWireGuardReserved(props)
  const commitWireGuard = (next: Record<string, unknown>) => commitSettings(ob, next, patchOutbound)
  const peers = Array.isArray(s.peers) ? s.peers.map(readPeerRow) : []
  const commitPeers = (nextPeers: WireGuardPeerRow[]) => {
    const next = { ...readSettings(ob) }
    const cleaned = nextPeers.map(peerSettings)
    if (cleaned.length > 0) next.peers = cleaned
    else delete next.peers
    commitWireGuard(next)
  }
  return { ...wireGuardValues(s), ...reserved, commitWireGuard, peers, commitPeers }
}

type WireGuardPart = { props: OutboundSettingsProps; model: ReturnType<typeof useWireGuardFields> }
type PeerPart = WireGuardPart & { peer: WireGuardPeerRow; index: number }

function WireGuardIdentity({ props, model }: WireGuardPart) {
  const { ob, t } = props
  const { secretKey, addresses, mtu, workers, commitWireGuard } = model
  return <>
        <div className="flex w-full min-w-0 flex-col gap-2 sm:col-span-2">
          <Label className="text-xs font-medium">{t('coreEditor.outbound.wireguard.secretKey', { defaultValue: 'Secret Key' })}</Label>
          <Input
            type="password"
            autoComplete="new-password"
            dir="ltr"
            className="h-10 w-full min-w-0 text-xs"
            value={secretKey}
            onChange={e => {
              const v = e.target.value.trim()
              const next = { ...readSettings(ob) }
              if (!v) delete next.secretKey
              else next.secretKey = v
              commitWireGuard(next)
            }}
          />
        </div>

        <div className="flex w-full min-w-0 flex-col gap-2 sm:col-span-2">
          <Label className="text-xs font-medium">{t('coreEditor.outbound.wireguard.address', { defaultValue: 'Server Address' })}</Label>
          <StringArrayPopoverInput
            value={addresses}
            onChange={nextAddresses => {
              const next = { ...readSettings(ob) }
              if (nextAddresses.length > 0) next.address = nextAddresses
              else delete next.address
              commitWireGuard(next)
            }}
            placeholder="172.16.0.2/32"
            addPlaceholder={t('coreEditor.outbound.wireguard.addressAddPlaceholder', { defaultValue: 'Add address' })}
            addButtonLabel={t('coreEditor.outbound.wireguard.addItem', { defaultValue: 'Add' })}
            itemsLabel={t('coreEditor.outbound.wireguard.addressItems', { defaultValue: 'Addresses' })}
            emptyMessage={t('coreEditor.outbound.wireguard.noAddresses', { defaultValue: 'No address added.' })}
            className="h-10 w-full max-w-none min-w-0"
          />
        </div>

        <div className="flex w-full min-w-0 flex-col gap-2">
          <Label className="text-xs font-medium">{t('coreEditor.outbound.wireguard.mtu', { defaultValue: 'MTU' })}</Label>
          <Input
            dir="ltr"
            inputMode="numeric"
            className="h-10 w-full min-w-0 text-xs"
            placeholder="1280"
            value={mtu}
            onChange={e => {
              const next = { ...readSettings(ob) }
              const parsed = parseNumberSetting(e.target.value)
              if (parsed === undefined) delete next.mtu
              else next.mtu = parsed
              commitWireGuard(next)
            }}
          />
        </div>

        <div className="flex w-full min-w-0 flex-col gap-2">
          <Label className="text-xs font-medium">{t('coreEditor.outbound.wireguard.workers', { defaultValue: 'Workers' })}</Label>
          <Input
            dir="ltr"
            inputMode="numeric"
            className="h-10 w-full min-w-0 text-xs"
            placeholder="2"
            value={workers}
            onChange={e => {
              const next = { ...readSettings(ob) }
              const parsed = parseNumberSetting(e.target.value)
              if (parsed === undefined) delete next.workers
              else next.workers = parsed
              commitWireGuard(next)
            }}
          />
          <p className="text-muted-foreground text-xs leading-relaxed">
            {t('coreEditor.outbound.wireguard.legacyFieldHint', {
              ...WIREGUARD_OUTBOUND_LEGACY_FIELDS.workers,
              defaultValue: 'Only Xray {{lastRelease}} and older read this; {{removedIn}} removed it.',
            })}
          </p>
        </div>
  </>
}

function WireGuardRuntime({ props, model }: WireGuardPart) {
  const { ob, t } = props
  const { reservedText, reservedInvalid, setReservedText, domainStrategy, commitWireGuard } = model
  return <>
        <div className="flex w-full min-w-0 flex-col gap-2">
          <Label className="text-xs font-medium">{t('coreEditor.outbound.wireguard.reserved', { defaultValue: 'Reserved' })}</Label>
          <Input
            dir="ltr"
            className="h-10 w-full min-w-0 text-xs"
            placeholder="0, 0, 0"
            value={reservedText}
            onChange={e => {
              const text = e.target.value
              setReservedText(text)
              commitWireGuard(applyWireguardOutboundReservedInput(readSettings(ob), text))
            }}
          />
          {reservedInvalid ? (
            <p className="text-destructive text-xs">{wireguardOutboundIssueMessage(t, { field: 'reserved' })}</p>
          ) : (
            <p className="text-muted-foreground text-xs leading-relaxed">
              {t('coreEditor.outbound.wireguard.reservedHint', {
                defaultValue: 'Three bytes from 0 to 255, for example 1, 2, 3 or [1,2,3].',
              })}
            </p>
          )}
        </div>

        <div className="flex w-full min-w-0 flex-col gap-2">
          <Label className="text-xs font-medium">{t('coreEditor.outbound.wireguard.domainStrategy', { defaultValue: 'Domain Strategy' })}</Label>
          <Select
            dir="ltr"
            value={domainStrategy}
            onValueChange={v => {
              const next = { ...readSettings(ob) }
              if (v === '__default__') delete next.domainStrategy
              else next.domainStrategy = v
              commitWireGuard(next)
            }}
          >
            <SelectTrigger className="h-10 w-full min-w-0" dir="ltr">
              <SelectValue />
            </SelectTrigger>
            <SelectContent dir="ltr">
              <SelectItem value="__default__">{t('coreEditor.outbound.wireguard.default', { defaultValue: 'Default' })}</SelectItem>
              <SelectItem value="ForceIP">ForceIP</SelectItem>
              <SelectItem value="ForceIPv4">ForceIPv4</SelectItem>
              <SelectItem value="ForceIPv6">ForceIPv6</SelectItem>
            </SelectContent>
          </Select>
          <p className="text-muted-foreground text-xs leading-relaxed">
            {t('coreEditor.outbound.wireguard.legacyFieldHint', {
              ...WIREGUARD_OUTBOUND_LEGACY_FIELDS.domainStrategy,
              defaultValue: 'Only Xray {{lastRelease}} and older read this; {{removedIn}} removed it.',
            })}
          </p>
        </div>

  </>
}

function WireGuardKernelMode({ props, model }: WireGuardPart) {
  const { ob, t } = props
  const { kernelTunChoice, commitWireGuard } = model
  return (
        <div className="flex w-full min-w-0 flex-col gap-2">
          <Label className="text-xs font-medium">{t('coreEditor.outbound.wireguard.kernelMode', { defaultValue: 'Kernel mode' })}</Label>
          <Select dir="ltr" value={kernelTunChoice} onValueChange={v => commitWireGuard(applyWireguardKernelTunChoice(readSettings(ob), v as WireguardKernelTunChoice))}>
            <SelectTrigger className="h-10 w-full min-w-0" dir="ltr">
              <SelectValue />
            </SelectTrigger>
            <SelectContent dir="ltr">
              <SelectItem value="__default__">{t('coreEditor.outbound.wireguard.kernelModeDefault', { defaultValue: 'Default' })}</SelectItem>
              <SelectItem value="kernel">{t('coreEditor.outbound.wireguard.kernelModeKernel', { defaultValue: 'Kernel TUN' })}</SelectItem>
              <SelectItem value="userspace">{t('coreEditor.outbound.wireguard.kernelModeUserspace', { defaultValue: 'Userspace (gVisor)' })}</SelectItem>
            </SelectContent>
          </Select>
          <p className="text-muted-foreground text-xs leading-relaxed">
            {t('coreEditor.outbound.wireguard.kernelModeHint', {
              defaultValue: 'Saved as noKernelTun. Kernel TUN needs Linux and CAP_NET_ADMIN; otherwise Xray uses userspace. Default behaves like Kernel TUN: Xray uses kernel TUN when supported, otherwise userspace.',
            })}
          </p>
        </div>
  )
}

function WireGuardDns({ props, model }: WireGuardPart) {
  const { ob, t } = props
  const { dnsServers, dnsIssue, commitWireGuard } = model
  return (
        <div className="flex w-full min-w-0 flex-col gap-2">
          <Label className="text-xs font-medium">{t('coreEditor.outbound.wireguard.dns', { defaultValue: 'DNS' })}</Label>
          <StringArrayPopoverInput
            value={dnsServers}
            onChange={nextDns => {
              const next = { ...readSettings(ob) }
              delete next.DNS
              if (nextDns.length > 0) next.remoteDNS = nextDns
              else delete next.remoteDNS
              commitWireGuard(next)
            }}
            placeholder="1.1.1.1"
            addPlaceholder={t('coreEditor.outbound.wireguard.dnsAddPlaceholder', { defaultValue: 'Add DNS server' })}
            addButtonLabel={t('coreEditor.outbound.wireguard.addItem', { defaultValue: 'Add' })}
            itemsLabel={t('coreEditor.outbound.wireguard.dnsItems', { defaultValue: 'DNS servers' })}
            emptyMessage={t('coreEditor.outbound.wireguard.noDns', { defaultValue: 'No DNS server added.' })}
            className="h-10 w-full max-w-none min-w-0"
          />
          <p className="text-muted-foreground text-xs leading-relaxed">{t('coreEditor.outbound.wireguard.dnsHint', { defaultValue: 'IP addresses only. Read by Xray v26.9.8 and newer.' })}</p>
          {dnsIssue && <p className="text-destructive text-xs">{wireguardOutboundIssueMessage(t, dnsIssue)}</p>}
        </div>
  )
}

function PeerAllowedIps({ props, model, peer, index }: PeerPart) {
  const { t } = props
  const { peers, commitPeers } = model
  return (
                    <div className="flex min-w-0 flex-col gap-1.5 sm:col-span-2">
                      <Label className="text-muted-foreground text-xs font-medium">{t('coreEditor.outbound.wireguard.allowedIPs', { defaultValue: 'Allowed IPs' })}</Label>
                      <StringArrayPopoverInput
                        value={peer.allowedIPs}
                        onChange={nextAllowedIps => {
                          const next = [...peers]
                          next[index] = { ...next[index], allowedIPs: nextAllowedIps }
                          commitPeers(next)
                        }}
                        placeholder="0.0.0.0/0"
                        addPlaceholder={t('coreEditor.outbound.wireguard.allowedIPsAddPlaceholder', { defaultValue: 'Add CIDR' })}
                        addButtonLabel={t('coreEditor.outbound.wireguard.addItem', { defaultValue: 'Add' })}
                        itemsLabel={t('coreEditor.outbound.wireguard.allowedIPsItems', { defaultValue: 'Allowed IPs' })}
                        emptyMessage={t('coreEditor.outbound.wireguard.noAllowedIPs', { defaultValue: 'No CIDR added.' })}
                        className="h-10 w-full max-w-none min-w-0"
                      />
                    </div>
  )
}

function WireGuardPeer({ props, model, peer, index }: PeerPart) {
  const { t } = props
  const { peers, commitPeers } = model
  return (
                <div className="w-full min-w-0 space-y-3 p-3">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground text-xs font-medium">
                      {t('coreEditor.outbound.wireguard.peerLabel', { defaultValue: 'Peer' })} {index + 1}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="text-destructive hover:text-destructive size-8"
                      title={t('coreEditor.outbound.wireguard.removePeer', { defaultValue: 'Remove peer' })}
                      aria-label={t('coreEditor.outbound.wireguard.removePeer', { defaultValue: 'Remove peer' })}
                      onClick={() => commitPeers(peers.filter((_, i) => i !== index))}
                    >
                      <Trash2 className="size-4" aria-hidden />
                    </Button>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="flex min-w-0 flex-col gap-1.5 sm:col-span-2">
                      <Label className="text-muted-foreground text-xs font-medium">{t('coreEditor.outbound.wireguard.publicKey', { defaultValue: 'Public Key' })}</Label>
                      <Input
                        dir="ltr"
                        className="h-10 w-full min-w-0 text-xs"
                        value={peer.publicKey}
                        onChange={e => {
                          const next = [...peers]
                          next[index] = { ...next[index], publicKey: e.target.value }
                          commitPeers(next)
                        }}
                      />
                    </div>

                    <div className="flex min-w-0 flex-col gap-1.5 sm:col-span-2">
                      <Label className="text-muted-foreground text-xs font-medium">{t('coreEditor.outbound.wireguard.preSharedKey', { defaultValue: 'PreShared Key' })}</Label>
                      <WireGuardPresharedKeyInput value={peer.preSharedKey ?? ''}
                        generateLabel={t('coreEditor.wg.generatePreSharedKey', { defaultValue: 'Generate pre-shared key' })}
                        onChange={value => {
                          const next = [...peers]
                          next[index] = { ...next[index], preSharedKey: value.trim() === '' ? undefined : value }
                          commitPeers(next)
                        }} />
                    </div>

                    <div className="flex min-w-0 flex-col gap-1.5">
                      <Label className="text-muted-foreground text-xs font-medium">{t('coreEditor.outbound.wireguard.endpoint', { defaultValue: 'Endpoint' })}</Label>
                      <Input
                        dir="ltr"
                        className="h-10 w-full min-w-0 text-xs"
                        placeholder="example.com:51820"
                        value={peer.endpoint ?? ''}
                        onChange={e => {
                          const next = [...peers]
                          next[index] = { ...next[index], endpoint: e.target.value.trim() === '' ? undefined : e.target.value }
                          commitPeers(next)
                        }}
                      />
                    </div>

                    <div className="flex min-w-0 flex-col gap-1.5">
                      <Label className="text-muted-foreground text-xs font-medium">{t('coreEditor.outbound.wireguard.keepAlive', { defaultValue: 'Keep alive' })}</Label>
                      <Input
                        dir="ltr"
                        inputMode="numeric"
                        className="h-10 w-full min-w-0 text-xs"
                        placeholder="25"
                        value={peer.keepAlive !== undefined ? String(peer.keepAlive) : ''}
                        onChange={e => {
                          const next = [...peers]
                          next[index] = { ...next[index], keepAlive: e.target.value.trim() === '' ? undefined : e.target.value }
                          commitPeers(next)
                        }}
                      />
                    </div>

      <PeerAllowedIps props={props} model={model} peer={peer} index={index} />
      </div>
    </div>
  )
}

function WireGuardPeers({ props, model }: WireGuardPart) {
  const { t } = props
  const { peers, commitPeers } = model
  return (
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <Label className="text-xs font-medium">{t('coreEditor.outbound.wireguard.peers', { defaultValue: 'Peers' })}</Label>
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="size-9"
            title={t('coreEditor.outbound.wireguard.addPeer', { defaultValue: 'Add peer' })}
            aria-label={t('coreEditor.outbound.wireguard.addPeer', { defaultValue: 'Add peer' })}
            onClick={() => commitPeers([...peers, { publicKey: '', endpoint: '', allowedIPs: ['0.0.0.0/0', '::/0'] }])}
          >
            <Plus className="size-4" aria-hidden />
          </Button>
        </div>

        <div className="rounded-md border">
          {peers.length === 0 ? (
            <div className="text-muted-foreground px-3 py-2 text-xs">{t('coreEditor.outbound.wireguard.noPeers', { defaultValue: 'No peers added.' })}</div>
          ) : (
            <div className="divide-y">
      {peers.map((peer, index) => <WireGuardPeer key={`outbound-wg-peer-${index}`} props={props} model={model} peer={peer} index={index} />)}
            </div>
          )}
        </div>
      </div>
  )
}

export function OutboundWireGuardSettings(props: OutboundSettingsProps) {
  const model = useWireGuardFields(props)
  return (
    <div className="flex w-full flex-col gap-4">
      <div className="grid w-full gap-4 sm:grid-cols-2">
        <WireGuardIdentity props={props} model={model} />
        <WireGuardRuntime props={props} model={model} />
        <WireGuardDns props={props} model={model} />
        <WireGuardKernelMode props={props} model={model} />
      </div>
      <WireGuardPeers props={props} model={model} />
    </div>
  )
}
