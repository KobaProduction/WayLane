import { useEffect, useMemo, useState } from 'react'
import { useTheme } from '@/shared/lib/theme-provider'

function readStoredColorTheme(): string | undefined {
  try {
    return localStorage.getItem('color-theme') || 'default'
  } catch {
    return undefined
  }
}

function listenToColorTheme(key: string, update: (key: string) => void) {
  function storageChanged(event: StorageEvent) {
    if (event.key === 'color-theme') update(event.newValue || 'default')
  }
  function checkLocalChange() {
    const current = readStoredColorTheme()
    if (current !== undefined && current !== key) update(current)
  }
  window.addEventListener('storage', storageChanged)
  const interval = setInterval(checkLocalChange, 100)
  return () => {
    window.removeEventListener('storage', storageChanged)
    clearInterval(interval)
  }
}

function useColorThemeKey() {
  const [key, setKey] = useState(() => readStoredColorTheme() ?? 'default')
  useEffect(() => listenToColorTheme(key, setKey), [key])
  return key
}

const HUE_LIMITS = [1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6]

function hueChannels(hue: number, chroma: number, secondary: number) {
  const sectors = [
    [chroma, secondary, 0],
    [secondary, chroma, 0],
    [0, chroma, secondary],
    [0, secondary, chroma],
    [secondary, 0, chroma],
  ]
  return sectors[HUE_LIMITS.findIndex(limit => hue < limit)] ?? [chroma, 0, secondary]
}

export function hslProgressColor(value: string) {
  const parts = value.split(' ').map(part => parseFloat(part))
  if (parts.length !== 3) return undefined
  const [hue, saturation, light] = parts
  const h = hue / 360
  const l = light / 100
  const s = saturation / 100
  const chroma = (1 - Math.abs(2 * l - 1)) * s
  const secondary = chroma * (1 - Math.abs(((h * 6) % 2) - 1))
  const offset = l - chroma / 2
  const rgb = hueChannels(h, chroma, secondary).map(channel => Math.round((channel + offset) * 255))
  return `rgb(${rgb.join(', ')})`
}

function computedProgressColor(color: string | undefined, fallback: string) {
  if (color) return color
  const primary = getComputedStyle(document.documentElement).getPropertyValue('--primary').trim()
  return hslProgressColor(primary) ?? fallback
}

export function useLoadingBarColor(color?: string) {
  const { resolvedTheme, customization, colorTheme } = useTheme()
  const colorThemeKey = useColorThemeKey()
  const [themeKey, setThemeKey] = useState(resolvedTheme)
  useEffect(() => { setThemeKey(resolvedTheme) }, [resolvedTheme])
  // Re-read the applied CSS variable after either the provider or persisted theme changes.
  return useMemo(() => computedProgressColor(color, resolvedTheme === 'dark' ? '#3b82f6' : '#2563eb'),
    [color, resolvedTheme, themeKey, colorThemeKey, colorTheme, customization])
}
