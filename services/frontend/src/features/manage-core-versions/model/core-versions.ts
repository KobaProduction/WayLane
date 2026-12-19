export type CoreEngine = 'xray' | 'blazecore'
export type CoreVersionChannel = 'stable' | 'prerelease' | 'nightly'
export type CoreNightlyStatus = 'listed' | 'not_published' | 'unavailable'
export type CoreVersionsStatus = 'loading' | 'ready' | 'unavailable'
export type CoreInstallStatus = 'waiting' | 'unknown' | 'stale' | 'failed' | 'cancelled'
export type CoreVersionOption = Readonly<{
  id: string
  tag: string
  version: string
  channel: CoreVersionChannel
  selectable: boolean
}>
export type CoreVersionEvidence = { version: string; current: boolean }

export type CoreConfigurationEvidence =
  | { status: 'loading' | 'unavailable' | 'notAssigned' | 'onNode' }
  | { status: 'assigned'; id: string; revision?: number }

const channelOrder: readonly CoreVersionChannel[] = ['stable', 'prerelease', 'nightly']

export function publishedCoreChannels(versions: readonly CoreVersionOption[]) {
  return channelOrder.filter(channel => versions.some(option => option.channel === channel))
}

export function visibleCoreRelease(
  versions: readonly CoreVersionOption[], preferred: CoreVersionChannel, selected: string,
) {
  const channels = publishedCoreChannels(versions)
  const channel = channels.includes(preferred) ? preferred : channels[0] ?? ''
  const options = versions.filter(option => option.channel === channel)
  return { channels, channel, options, selection: options.find(option => option.id === selected && option.selectable) ?? null }
}
