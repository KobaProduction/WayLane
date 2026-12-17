import { createContext, useContext, useEffect, useState, useCallback, useMemo } from 'react'
import { colorThemes, composeTheme, LEGACY_COLOR_THEME, LEGACY_THEME_TO_BASE, type ColorTheme, type BaseColor } from '@/shared/config/color-themes'
import { applyThemeCustomization, DEFAULT_THEME_CUSTOMIZATION, parseThemeCustomization, type ThemeCustomization, type ThemeDensity, type ThemeNeutral, type ThemeSurface } from './theme-color'

export type Theme = 'dark' | 'light' | 'system'
export type Radius = string
export type { ColorTheme, BaseColor, ThemeCustomization, ThemeDensity, ThemeNeutral, ThemeSurface }

type ThemeProviderProps = {
  children: React.ReactNode
  defaultTheme?: Theme
  defaultColorTheme?: ColorTheme
  defaultRadius?: Radius
  storageKey?: string
  colorStorageKey?: string
  radiusStorageKey?: string
  customizationStorageKey?: string
}

type ThemeProviderState = {
  theme: Theme
  colorTheme: ColorTheme
  radius: Radius
  customization: ThemeCustomization
  resolvedTheme: 'light' | 'dark'
  setTheme: (theme: Theme) => void
  setColorTheme: (colorTheme: ColorTheme) => void
  setRadius: (radius: Radius) => void
  setCustomization: (patch: Partial<ThemeCustomization>) => void
  resetToDefaults: () => void
  isSystemTheme: boolean
}

const initialState: ThemeProviderState = {
  theme: 'system',
  colorTheme: 'default',
  radius: '0.5rem',
  customization: DEFAULT_THEME_CUSTOMIZATION,
  resolvedTheme: 'light',
  setTheme: () => null,
  setColorTheme: () => null,
  setRadius: () => null,
  setCustomization: () => null,
  resetToDefaults: () => null,
  isSystemTheme: true,
}

const ThemeProviderContext = createContext<ThemeProviderState>(initialState)

const VALID_THEMES: Theme[] = ['light', 'dark', 'system']
const RADIUS_MIN = 0
const RADIUS_MAX = 1.5

const safeLocalStorage = {
  getItem: (key: string): string | null => {
    try {
      return localStorage.getItem(key)
    } catch (error) {
      console.warn(`Failed to get localStorage item ${key}:`, error)
      return null
    }
  },
  setItem: (key: string, value: string): boolean => {
    try {
      localStorage.setItem(key, value)
      return true
    } catch (error) {
      console.warn(`Failed to set localStorage item ${key}:`, error)
      return false
    }
  },
  removeItem: (key: string): boolean => {
    try {
      localStorage.removeItem(key)
      return true
    } catch (error) {
      console.warn(`Failed to remove localStorage item ${key}:`, error)
      return false
    }
  },
}

const applyThemeVars = (vars: Record<string, string>) => {
  const root = document.documentElement
  Object.entries(vars).forEach(([key, value]) => {
    root.style.setProperty(key, value)
  })
}

const getSystemTheme = (): 'light' | 'dark' => {
  if (typeof window === 'undefined') return 'light'
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export function parseRadius(value: string | null, fallback: Radius = '0.5rem'): Radius {
  if (value === '0') return '0'
  if (!value) return fallback
  const match = value.trim().match(/^([\d.]+)rem$/)
  if (!match) return fallback
  const amount = Number(match[1])
  if (Number.isNaN(amount) || amount < RADIUS_MIN || amount > RADIUS_MAX) return fallback
  return `${amount}rem`
}

export function formatRadius(value: number): Radius {
  const amount = Math.round(Math.min(RADIUS_MAX, Math.max(RADIUS_MIN, value)) * 100) / 100
  return amount === 0 ? '0' : `${amount}rem`
}

type ThemeValues = Pick<ThemeProviderState, 'theme' | 'colorTheme' | 'radius' | 'customization'>
type ThemeDefaults = Pick<ThemeValues, 'theme' | 'colorTheme' | 'radius'>
type ResolvedTheme = ThemeProviderState['resolvedTheme']
type ThemeStorageKeys = Pick<Required<ThemeProviderProps>, 'storageKey' | 'colorStorageKey' | 'radiusStorageKey' | 'customizationStorageKey'>

function readMode(storageKey: string, fallback: Theme): Theme {
  const saved = safeLocalStorage.getItem(storageKey) as Theme
  return saved && VALID_THEMES.includes(saved) ? saved : fallback
}

function readColorTheme(colorStorageKey: string, fallback: ColorTheme): ColorTheme {
  const saved = safeLocalStorage.getItem(colorStorageKey)
  if (saved && LEGACY_THEME_TO_BASE[saved]) return 'default'
  const migrated = saved ? (LEGACY_COLOR_THEME[saved] ?? saved) : saved
  return migrated && Object.keys(colorThemes).includes(migrated) ? (migrated as ColorTheme) : fallback
}

function readCustomization(customizationStorageKey: string, colorStorageKey: string): ThemeCustomization {
  const parsed = parseThemeCustomization(safeLocalStorage.getItem(customizationStorageKey))
  const savedColor = safeLocalStorage.getItem(colorStorageKey)
  const legacyBase = savedColor ? LEGACY_THEME_TO_BASE[savedColor] : undefined
  return legacyBase && parsed.baseColor === 'default' ? { ...parsed, baseColor: legacyBase } : parsed
}

function useThemeStorageState(keys: ThemeStorageKeys, defaults: ThemeDefaults) {
  const { storageKey, colorStorageKey, radiusStorageKey, customizationStorageKey } = keys
  const [theme, setThemeState] = useState<Theme>(() => readMode(storageKey, defaults.theme))
  const [colorTheme, setColorThemeState] = useState<ColorTheme>(() => readColorTheme(colorStorageKey, defaults.colorTheme))
  const [radius, setRadiusState] = useState<Radius>(() => parseRadius(safeLocalStorage.getItem(radiusStorageKey), defaults.radius))
  const [customization, setCustomizationState] = useState<ThemeCustomization>(() => readCustomization(customizationStorageKey, colorStorageKey))

  return { theme, colorTheme, radius, customization, setThemeState, setColorThemeState, setRadiusState, setCustomizationState }
}

type ThemeStorageState = ReturnType<typeof useThemeStorageState>

function applyTheme(mode: ResolvedTheme, values: ThemeValues) {
  const root = document.documentElement
  const { colorTheme, radius, customization } = values

  root.classList.remove('light', 'dark')
  root.classList.add(mode)
  root.dataset.density = customization.density
  root.dataset.surface = customization.surface
  root.dataset.style = customization.style

  applyThemeVars({
    ...applyThemeCustomization(composeTheme(customization.baseColor, colorTheme, mode), customization),
    '--radius': radius,
  })
}

function resolveTheme(theme: Theme): ResolvedTheme {
  return theme === 'system' ? getSystemTheme() : theme === 'dark' ? 'dark' : 'light'
}

function useSystemThemeListener(values: ThemeValues, setResolvedTheme: (theme: ResolvedTheme) => void) {
  const { theme, colorTheme, radius, customization } = values
  useEffect(() => {
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)')

    const handleChange = (event: MediaQueryListEvent) => {
      if (theme !== 'system') return
      const systemTheme = event.matches ? 'dark' : 'light'
      setResolvedTheme(systemTheme)
      applyTheme(systemTheme, { theme, colorTheme, radius, customization })
    }

    mediaQuery.addEventListener('change', handleChange)
    return () => mediaQuery.removeEventListener('change', handleChange)
  }, [theme, colorTheme, radius, customization, setResolvedTheme])
}

function useResolvedTheme(values: ThemeValues) {
  const { theme, colorTheme, radius, customization } = values
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>(() => resolveTheme(theme))
  useSystemThemeListener(values, setResolvedTheme)

  useEffect(() => {
    const mode = resolveTheme(theme)
    setResolvedTheme(mode)
    applyTheme(mode, { theme, colorTheme, radius, customization })
  }, [theme, colorTheme, radius, customization])

  return resolvedTheme
}

function persistThemeValue(key: string, value: string, setting: string) {
  if (!safeLocalStorage.setItem(key, value)) {
    console.warn('Failed to save ' + setting + ' to localStorage, changes may not persist')
  }
}

function useSetTheme(storageKey: string, setThemeState: ThemeStorageState['setThemeState']) {
  return useCallback((newTheme: Theme) => {
    persistThemeValue(storageKey, newTheme, 'theme')
    setThemeState(newTheme)
  }, [storageKey, setThemeState])
}

function useSetColorTheme(colorStorageKey: string, setColorThemeState: ThemeStorageState['setColorThemeState']) {
  return useCallback((newColorTheme: ColorTheme) => {
    if (!Object.keys(colorThemes).includes(newColorTheme)) {
      console.warn('Invalid color theme: ' + newColorTheme)
      return
    }
    persistThemeValue(colorStorageKey, newColorTheme, 'color theme')
    setColorThemeState(newColorTheme)
  }, [colorStorageKey, setColorThemeState])
}

function useSetRadius(radiusStorageKey: string, radius: Radius, setRadiusState: ThemeStorageState['setRadiusState']) {
  return useCallback((newRadius: Radius) => {
    const parsed = parseRadius(newRadius, radius)
    persistThemeValue(radiusStorageKey, parsed, 'radius')
    setRadiusState(parsed)
  }, [radiusStorageKey, radius, setRadiusState])
}

function useSetCustomization(customizationStorageKey: string, state: ThemeStorageState) {
  const { customization, setCustomizationState } = state
  const persistCustomization = useCallback((next: ThemeCustomization) => {
    setCustomizationState(next)
    persistThemeValue(customizationStorageKey, JSON.stringify(next), 'theme customization')
  }, [customizationStorageKey, setCustomizationState])

  return useCallback((patch: Partial<ThemeCustomization>) => {
    persistCustomization({ ...customization, ...patch })
  }, [customization, persistCustomization])
}

function useResetTheme(keys: ThemeStorageKeys, defaults: ThemeDefaults, state: ThemeStorageState) {
  const { storageKey, colorStorageKey, radiusStorageKey, customizationStorageKey } = keys
  const { theme, colorTheme, radius } = defaults
  const { setThemeState, setColorThemeState, setRadiusState, setCustomizationState } = state
  return useCallback(() => {
    safeLocalStorage.removeItem(storageKey)
    safeLocalStorage.removeItem(colorStorageKey)
    safeLocalStorage.removeItem(radiusStorageKey)
    safeLocalStorage.removeItem(customizationStorageKey)

    setThemeState(theme)
    setColorThemeState(colorTheme)
    setRadiusState(radius)
    setCustomizationState({ ...DEFAULT_THEME_CUSTOMIZATION })
  }, [storageKey, colorStorageKey, radiusStorageKey, customizationStorageKey, theme, colorTheme, radius,
    setThemeState, setColorThemeState, setRadiusState, setCustomizationState])
}

export function ThemeProvider({
  children,
  defaultTheme = 'system',
  defaultColorTheme = 'default',
  defaultRadius = '0.5rem',
  storageKey = 'theme',
  colorStorageKey = 'color-theme',
  radiusStorageKey = 'radius',
  customizationStorageKey = 'theme-customization',
  ...props
}: ThemeProviderProps) {
  const keys = { storageKey, colorStorageKey, radiusStorageKey, customizationStorageKey }
  const defaults = { theme: defaultTheme, colorTheme: defaultColorTheme, radius: defaultRadius }
  const state = useThemeStorageState(keys, defaults)
  const { theme, colorTheme, radius, customization } = state
  const resolvedTheme = useResolvedTheme(state)
  const setTheme = useSetTheme(storageKey, state.setThemeState)
  const setColorTheme = useSetColorTheme(colorStorageKey, state.setColorThemeState)
  const setRadius = useSetRadius(radiusStorageKey, radius, state.setRadiusState)
  const setCustomization = useSetCustomization(customizationStorageKey, state)
  const resetToDefaults = useResetTheme(keys, defaults, state)

  const value: ThemeProviderState = useMemo(
    () => ({
      theme,
      colorTheme,
      radius,
      customization,
      resolvedTheme,
      setTheme,
      setColorTheme,
      setRadius,
      setCustomization,
      resetToDefaults,
      isSystemTheme: theme === 'system',
    }),
    [theme, colorTheme, radius, customization, resolvedTheme, setTheme, setColorTheme, setRadius, setCustomization, resetToDefaults],
  )

  return (
    <ThemeProviderContext.Provider {...props} value={value}>
      {children}
    </ThemeProviderContext.Provider>
  )
}

export const useTheme = () => {
  const context = useContext(ThemeProviderContext)
  if (context === undefined) {
    throw new Error('useTheme must be used within a ThemeProvider')
  }
  return context
}

export { colorThemes }
export { DEFAULT_THEME_CUSTOMIZATION } from './theme-color'
