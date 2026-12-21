export type NativePresetPlacement = 'append' | 'replace' | 'merge' | 'concat'
export type NativePresetValueShape = import('./native-preset-slots').NativePresetValueShape

export function nativePresetShapeCompatible(shape: NativePresetValueShape | undefined,
  expected: NativePresetValueShape | null): boolean {
  return !expected || !shape || shape === 'unknown' || shape === expected
}
