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
