/** Safe, descriptive shortcuts for the existing PasarGuard preset selector.
 * These are schema examples, not evidence that a protected field exists.
 * The server validates existence, type, and identity before attachment. */
export type NativePresetPlacement = 'append' | 'replace' | 'merge' | 'concat'
export type NativePresetTarget = { index: number; name: string; kind: string }
export type NativePresetTargetShortcut = { pointer: string; labelKey: string }

export function nativePresetTargetShortcuts(
  target: NativePresetTarget | undefined,
  placement: NativePresetPlacement,
): NativePresetTargetShortcut[] {
  if (!target || !Number.isSafeInteger(target.index) || target.index < 0) return []
  const base = `/${target.index}`
  if (placement === 'replace') {
    if (target.kind === 'pem') return [{ pointer: `${base}/data`, labelKey: 'presetShortcutPem' }]
    if (target.kind === 'listener') return [{ pointer: `${base}/protocol/password`, labelKey: 'presetShortcutPassword' }]
  }
  if (placement === 'merge' && target.kind === 'listener') {
    return [{ pointer: `${base}/protocol`, labelKey: 'presetShortcutProtocol' }]
  }
  if (placement === 'concat') {
    if (target.kind === 'listener') return [{ pointer: `${base}/rules`, labelKey: 'presetShortcutRules' }]
    if (target.kind === 'egress') return [{ pointer: `${base}/client_chains`, labelKey: 'presetShortcutPaths' }]
  }
  return []
}
