/** Safe, descriptive shortcuts for the existing PasarGuard preset selector.
 * These are schema examples, not evidence that a protected field exists.
 * The server validates existence, type, and identity before attachment. */
export type NativePresetPlacement = 'append' | 'replace' | 'merge' | 'concat'
export type NativePresetTarget = { index: number; name: string; kind: string }
export type NativePresetValueShape = 'string' | 'object' | 'array' | 'number' | 'boolean' | 'null' | 'unknown'
export type NativePresetTargetShortcut = { pointer: string; labelKey: string; expectedShape: 'string' | 'object' | 'array' }

/** A known field/mode can reject an obviously incompatible catalog block.
 * Unknown shapes (nested references) still require trusted Backend preview. */
export function nativePresetExpectedShape(placement: NativePresetPlacement, pointer: string,
  shortcuts: readonly NativePresetTargetShortcut[]): 'string' | 'object' | 'array' | null {
  if (placement === 'merge') return 'object'
  if (placement === 'concat') return 'array'
  if (placement === 'replace') return shortcuts.find(shortcut => shortcut.pointer === pointer)?.expectedShape ?? null
  return null
}

export function nativePresetShapeCompatible(shape: NativePresetValueShape | undefined,
  expected: 'string' | 'object' | 'array' | null): boolean {
  return !expected || !shape || shape === 'unknown' || shape === expected
}

export function nativePresetTargetShortcuts(
  target: NativePresetTarget | undefined,
  placement: NativePresetPlacement,
): NativePresetTargetShortcut[] {
  if (!target || !Number.isSafeInteger(target.index) || target.index < 0) return []
  const base = `/${target.index}`
  if (placement === 'replace') {
    if (target.kind === 'pem') return [{ pointer: `${base}/data`, labelKey: 'presetShortcutPem', expectedShape: 'string' }]
    if (target.kind === 'listener') return [{ pointer: `${base}/protocol/password`, labelKey: 'presetShortcutPassword', expectedShape: 'string' }]
  }
  if (placement === 'merge' && target.kind === 'listener') {
    return [{ pointer: `${base}/protocol`, labelKey: 'presetShortcutProtocol', expectedShape: 'object' }]
  }
  if (placement === 'concat') {
    if (target.kind === 'listener') return [{ pointer: `${base}/rules`, labelKey: 'presetShortcutRules', expectedShape: 'array' }]
    if (target.kind === 'egress') return [{ pointer: `${base}/client_chains`, labelKey: 'presetShortcutPaths', expectedShape: 'array' }]
  }
  return []
}
