import { useTheme, type ColorTheme } from '@/shared/lib/theme-provider'
import { Button } from '@/shared/ui/button'
import { Switch } from '@/shared/ui/switch'
import { accentThemes, baseColorOrder, baseSwatches, colorThemeOrder, radiusPresets, themeStylePresets, type BaseColor, type ThemeStyle } from '@/shared/config/color-themes'
import { ColorDotPicker } from './color-dot-picker'
import { SegmentedControl } from './segmented-control'
import { ThemePreview } from './theme-preview'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { resolveTokenHex } from '@/shared/lib/theme-color'
import { cn } from '@/shared/lib/utils'
import { isPersianLocaleLanguage } from '@/shared/lib/datePickerUtils'
import {
  getChartViewTypePreference,
  getCoresListUseConfigModal,
  getDatePickerPreference,
  setChartViewTypePreference,
  setCoresListUseConfigModal,
  setDatePickerPreference,
  type ChartViewType,
  type DatePickerPreference,
} from '@/shared/lib/dashboardPreferenceStorage'
import { BarChart3, CalendarClock, Check, FileJson2, Languages, Monitor, Moon, Palette, RotateCcw, Ruler, Sun, SunMoon, SwatchBook, TrendingUp } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

const chartViewOptions = ['bar', 'area'] as const

function Section({
  icon,
  title,
  description,
  action,
  children,
}: {
  icon: ReactNode
  title: string
  description?: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2">
            {icon}
            <p className="text-base font-semibold sm:text-lg">{title}</p>
          </div>
          {description && <p className="text-muted-foreground text-xs leading-relaxed sm:text-sm">{description}</p>}
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
      {children}
    </section>
  )
}

type ThemeState = ReturnType<typeof useTheme>
type ThemeTranslation = ReturnType<typeof useTranslation>['t']

function toastThemeChange(t: ThemeTranslation, description: string) {
  toast.success(t('success'), { description, duration: 2000 })
}

function applyThemeStyle(theme: ThemeState, style: ThemeStyle) {
  const preset = themeStylePresets[style]
  theme.setCustomization({ style, density: preset.density, surface: preset.surface })
  theme.setRadius(preset.radius)
}

function themeAppearanceHandlers(theme: ThemeState, t: ThemeTranslation) {
  return {
    handleThemeChange: (mode: 'light' | 'dark' | 'system') => {
      theme.setTheme(mode)
      toastThemeChange(t, t('theme.themeChanged'))
    },
    handleColorChange: (color: ColorTheme) => {
      theme.setColorTheme(color)
      toastThemeChange(t, `${t('theme.themeSaved')} - ${t(`theme.${color}`)}`)
    },
    handleBaseChange: (baseColor: BaseColor) => {
      theme.setCustomization({ baseColor })
      toastThemeChange(t, `${t('theme.themeSaved')} - ${t(`theme.${baseColor}`)}`)
    },
    handleStyleChange: (style: ThemeStyle) => applyThemeStyle(theme, style),
  }
}

function useThemePreferenceValues() {
  const [datePickerPreference, setCalendar] = useState<DatePickerPreference>('locale')
  const [chartViewType, setChart] = useState<ChartViewType>('bar')
  const [coresListUseConfigModal, setEditor] = useState(false)
  useEffect(() => {
    setCalendar(getDatePickerPreference())
    setChart(getChartViewTypePreference())
    setEditor(getCoresListUseConfigModal())
  }, [])
  return { datePickerPreference, chartViewType, coresListUseConfigModal, setCalendar, setChart, setEditor }
}

type ThemePreferenceState = ReturnType<typeof useThemePreferenceValues>

function updateCalendar(preference: DatePickerPreference, state: ThemePreferenceState) {
  state.setCalendar(preference)
  setDatePickerPreference(preference)
}

function updateChart(view: ChartViewType, state: ThemePreferenceState) {
  state.setChart(view)
  setChartViewTypePreference(view)
}

function updateEditor(modal: boolean, state: ThemePreferenceState) {
  state.setEditor(modal)
  setCoresListUseConfigModal(modal)
}

function calendarModeCopy(t: ThemeTranslation): Record<DatePickerPreference, string> {
  return {
    locale: t('theme.datePickerModeLocale'),
    gregorian: t('theme.datePickerModeGregorian'),
    persian: t('theme.datePickerModePersian'),
  }
}

function saveEditorPreference(state: ThemePreferenceState, t: ThemeTranslation, modal: boolean) {
  updateEditor(modal, state)
  const label = t(modal ? 'theme.coresListEditorModal' : 'theme.coresListEditorFullPage')
  toastThemeChange(t, `${t('theme.coresListEditorSaved')} • ${label}`)
}

function themePreferencesHandlers(state: ThemePreferenceState, t: ThemeTranslation, localeCalendar: 'persian' | 'gregorian') {
  const persistDatePickerPreference = (preference: DatePickerPreference) => {
    updateCalendar(preference, state)
    toastThemeChange(t, `${t('theme.datePickerPreferenceSaved')} • ${calendarModeCopy(t)[preference]}`)
  }
  return {
    persistDatePickerPreference,
    handleDatePickerAutoToggle: (checked: boolean) => {
      if (checked) return persistDatePickerPreference('locale')
      persistDatePickerPreference(state.datePickerPreference === 'locale' ? localeCalendar : state.datePickerPreference)
    },
    handleChartViewTypeChange: (view: ChartViewType) => {
      updateChart(view, state)
      toastThemeChange(t, `${t('theme.chartViewSaved')} • ${t(view === 'bar' ? 'theme.chartViewBar' : 'theme.chartViewArea')}`)
    },
    handleCoresListUseConfigModalChange: (checked: boolean) => saveEditorPreference(state, t, checked),
  }
}

function useThemeReset(theme: ThemeState, state: ThemePreferenceState) {
  const { t } = useTranslation()
  const [isResetting, setIsResetting] = useState(false)
  const handleResetToDefaults = async () => {
    setIsResetting(true)
    try {
      theme.resetToDefaults()
      updateCalendar('locale', state)
      updateChart('bar', state)
      updateEditor(false, state)
      toast.success(t('success'), { description: t('theme.resetSuccess'), duration: 3000 })
    } catch {
      toast.error(t('error'), { description: t('theme.resetFailed'), duration: 3000 })
    } finally { setIsResetting(false) }
  }
  return { isResetting, handleResetToDefaults }
}

function ThemeStyleButton({ style, selected, label, description, handleStyleChange }: {
  style: ThemeStyle; selected: boolean; label: string; description: string; handleStyleChange: (style: ThemeStyle) => void
}) {
  return (
    <button
      type="button"
      onClick={() => handleStyleChange(style)}
      className={cn(
        'border-border/70 min-w-0 rounded-lg border p-2.5 text-start transition-colors sm:p-3',
        selected ? 'border-primary bg-primary/5' : 'bg-background hover:border-primary/50 hover:bg-accent/30',
      )}
    >
      <div className="flex items-center justify-between gap-1.5">
        <span className="truncate text-sm font-medium">{label}</span>
        {selected && <Check className="text-primary h-3.5 w-3.5 shrink-0" />}
      </div>
      <p className="text-muted-foreground mt-1 line-clamp-2 text-xs leading-relaxed">{description}</p>
    </button>
  )
}

function ThemeStyleOptions({ selectedStyle, handleStyleChange }: { selectedStyle: ThemeStyle; handleStyleChange: (style: ThemeStyle) => void }) {
  const { t } = useTranslation()
  const labels = {
    vega: t('theme.styleVega'), nova: t('theme.styleNova'), maia: t('theme.styleMaia'), lyra: t('theme.styleLyra'),
  }
  const descriptions = {
    vega: t('theme.styleVegaDescription'), nova: t('theme.styleNovaDescription'),
    maia: t('theme.styleMaiaDescription'), lyra: t('theme.styleLyraDescription'),
  }
  return (
    <Section icon={<Ruler className="text-primary h-4 w-4" />} title={t('theme.style')} description={t('theme.styleDescription')}>
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {(['vega', 'nova', 'maia', 'lyra'] as const).map(style => <ThemeStyleButton key={style}
          style={style} selected={selectedStyle === style} label={labels[style]} description={descriptions[style]} handleStyleChange={handleStyleChange}
        />)}
      </div>
    </Section>
  )
}

function ThemeRadiusOptions({ radius, setRadius }: Pick<ThemeState, 'radius' | 'setRadius'>) {
  const { t } = useTranslation()
  return (
    <Section icon={<Ruler className="text-primary h-4 w-4" />} title={t('theme.radius')} description={t('theme.radiusDescription')}>
      <div className="grid grid-cols-5 gap-1.5 sm:gap-2">
        {radiusPresets.map(option => (
          <button
            key={option.value}
            type="button"
            onClick={() => setRadius(option.value)}
            className={cn(
              'border-border/70 flex min-w-0 flex-col items-center gap-1.5 rounded-lg border px-1 py-2 transition-colors sm:gap-2 sm:px-2 sm:py-3',
              radius === option.value ? 'border-primary bg-primary/5' : 'bg-background hover:border-primary/50 hover:bg-accent/30',
            )}
          >
            <div className="bg-muted flex size-8 items-center justify-center border sm:size-10" style={{ borderRadius: option.value }}>
              <div className="bg-primary/40 size-3 sm:size-4" style={{ borderRadius: option.value }} />
            </div>
            <span className="text-center text-[10px] leading-tight font-medium sm:text-[11px]">{t(option.label)}</span>
          </button>
        ))}
      </div>
    </Section>
  )
}

function ThemeAppearanceSections({ appearance }: { appearance: ThemeState }) {
  const { t } = useTranslation()
  const { theme, colorTheme, radius, customization, resolvedTheme, setRadius, isSystemTheme } = appearance
  const { handleThemeChange, handleColorChange, handleBaseChange, handleStyleChange } = themeAppearanceHandlers(appearance, t)
  return <>
    <Section
      icon={<SunMoon className="text-primary h-4 w-4" />}
      title={t('theme.mode')}
      description={t('theme.modeDescription')}
      action={
        isSystemTheme ? (
          <span className="text-muted-foreground pt-1 text-xs sm:text-sm">
            {t('theme.system')}: {resolvedTheme === 'dark' ? t('theme.dark') : t('theme.light')}
          </span>
        ) : null
      }
    >
      <SegmentedControl
        value={theme}
        onChange={handleThemeChange}
        options={[
          { value: 'light', label: t('theme.light'), icon: <Sun className="h-4 w-4" /> },
          { value: 'dark', label: t('theme.dark'), icon: <Moon className="h-4 w-4" /> },
          { value: 'system', label: t('theme.system'), icon: <Monitor className="h-4 w-4" /> },
        ]}
      />
    </Section>

    <ThemeStyleOptions selectedStyle={customization.style} handleStyleChange={handleStyleChange} />

    <Section icon={<SwatchBook className="text-primary h-4 w-4" />} title={t('theme.baseColor')} description={t('theme.baseColorDescription')}>
      <ColorDotPicker
        value={customization.baseColor}
        options={baseColorOrder}
        onChange={handleBaseChange}
        getLabel={name => t(`theme.${name}`)}
        getColor={name => baseSwatches[name]}
      />
    </Section>

    <Section icon={<Palette className="text-primary h-4 w-4" />} title={t('theme.themeColor')} description={t('theme.themeColorDescription')}>
      <ColorDotPicker
        value={colorTheme}
        options={colorThemeOrder}
        onChange={handleColorChange}
        getLabel={name => t(`theme.${name}`)}
        getColor={name => (name === 'default' ? baseSwatches[customization.baseColor] : resolveTokenHex(accentThemes[name][resolvedTheme], '--primary'))}
      />
    </Section>

    <ThemeRadiusOptions radius={radius} setRadius={setRadius} />
  </>
}

function ThemePreferenceSections({ state }: { state: ThemePreferenceState }) {
  const { t, i18n } = useTranslation()
  const dir = useDirDetection()
  const { datePickerPreference, chartViewType, coresListUseConfigModal } = state
  const isDatePickerFollowingLocale = datePickerPreference === 'locale'
  const localeCalendar = isPersianLocaleLanguage(i18n.resolvedLanguage ?? i18n.language) ? 'persian' : 'gregorian'
  const datePickerModeCopy = calendarModeCopy(t)
  const { persistDatePickerPreference, handleDatePickerAutoToggle, handleChartViewTypeChange, handleCoresListUseConfigModalChange } =
    themePreferencesHandlers(state, t, localeCalendar)
  return <>
    <Section icon={<CalendarClock className="text-primary h-4 w-4" />} title={t('theme.datePicker')} description={t('theme.datePickerDescription')}>
      <div className="border-border/70 bg-muted/30 flex flex-col gap-3 rounded-lg border p-3 sm:p-4">
        <div className="flex items-start justify-between gap-3 sm:items-center">
          <div className="min-w-0 space-y-0.5">
            <p className="text-foreground text-sm font-medium">{t('theme.datePickerFollowLocale')}</p>
            <p className="text-muted-foreground text-xs leading-relaxed">{t('theme.datePickerManualHint')}</p>
          </div>
          <Switch className="shrink-0" checked={isDatePickerFollowingLocale} onCheckedChange={handleDatePickerAutoToggle} aria-label={t('theme.datePickerFollowLocale')} />
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center" dir={dir}>
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
            {(['gregorian', 'persian'] as const).map(option => (
              <Button key={option} type="button" variant={datePickerPreference === option ? 'default' : 'outline'} size="sm" disabled={isDatePickerFollowingLocale} onClick={() => persistDatePickerPreference(option)} className="w-full sm:w-auto">
                {datePickerModeCopy[option]}
              </Button>
            ))}
          </div>
          <span className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-xs">
            <Languages className="text-primary h-3.5 w-3.5 shrink-0" />
            <span className="text-foreground truncate font-medium">{datePickerModeCopy[datePickerPreference]}</span>
          </span>
        </div>
      </div>
    </Section>

    <Section icon={<BarChart3 className="text-primary h-4 w-4" />} title={t('theme.chartViewType')} description={t('theme.chartViewDescription')}>
      <SegmentedControl
        value={chartViewType}
        columns={2}
        onChange={value => handleChartViewTypeChange(value as ChartViewType)}
        options={chartViewOptions.map(option => ({
          value: option,
          label: option === 'bar' ? t('theme.chartViewBar') : t('theme.chartViewArea'),
          icon: option === 'bar' ? <BarChart3 className="h-4 w-4" /> : <TrendingUp className="h-4 w-4" />,
        }))}
      />
    </Section>

    <Section icon={<FileJson2 className="text-primary h-4 w-4" />} title={t('theme.coresListEditor')} description={t('theme.coresListEditorDescription')}>
      <div className="border-border/70 bg-muted/30 flex items-start justify-between gap-3 rounded-lg border p-3 sm:items-center sm:p-4">
        <div className="min-w-0 space-y-0.5">
          <p className="text-foreground text-sm font-medium">{t('theme.coresListEditorModal')}</p>
          <p className="text-muted-foreground text-xs leading-relaxed">{t('theme.coresListEditorModalHint')}</p>
        </div>
        <Switch className="shrink-0" checked={coresListUseConfigModal} onCheckedChange={handleCoresListUseConfigModalChange} aria-label={t('theme.coresListEditorModal')} />
      </div>
    </Section>
  </>
}

function ResetThemeSection({ isResetting, handleResetToDefaults }: ReturnType<typeof useThemeReset>) {
  const { t } = useTranslation()
  return (
    <section className="flex flex-col gap-3 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <RotateCcw className="text-primary h-4 w-4 shrink-0" />
          <p className="text-base font-semibold sm:text-lg">{t('theme.resetToDefaults')}</p>
        </div>
        <p className="text-muted-foreground text-xs leading-relaxed sm:text-sm">{t('theme.resetDescription')}</p>
      </div>
      <Button variant="outline" onClick={handleResetToDefaults} disabled={isResetting} className="w-full shrink-0 sm:w-auto">
        {isResetting ? t('theme.resetting') : t('theme.reset')}
      </Button>
    </section>
  )
}

export default function ThemeSettings() {
  const appearance = useTheme()
  const state = useThemePreferenceValues()
  const reset = useThemeReset(appearance, state)
  return (
    <div className="space-y-6 p-4 pb-10 sm:space-y-8 sm:py-6 lg:space-y-10 lg:py-8">
      <ThemeAppearanceSections appearance={appearance} />
      <ThemePreferenceSections state={state} />
      <ResetThemeSection {...reset} />
      <ThemePreview />
    </div>
  )
}
