export type BlazeInstall = {
  action: 'deploy'
  expected_generation: number
  release: { id: string; catalog_revision: string; expected_digest: string }
}

export function queuedGeneration(command: BlazeInstall, receipt: unknown): number {
  const expected = command.expected_generation + 1
  if (receipt && typeof receipt === 'object' && 'status' in receipt && receipt.status === 'pending' &&
    'action' in receipt && receipt.action === command.action &&
    'generation' in receipt && receipt.generation === expected) return expected
  throw new Error('BlazeCore release receipt did not match the confirmed operation')
}

export function blazeInstallFailure(reason: unknown) {
  const status = reason && typeof reason === 'object' && 'status' in reason ? reason.status : undefined
  if (status === 409) return 'nodes.blazecore.releaseCatalogStale'
  if (typeof status !== 'number' || status >= 500 || status === 408) return 'nodes.blazecore.operationUnknown'
  return 'runtime.failed'
}
