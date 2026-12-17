import { CommandGroup, CommandItem } from '@/shared/ui/command'
import { useTheme } from '@/shared/lib/theme-provider'
import { Monitor, Moon, Palette, Sun } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { searchValue } from './command-model'

const modes = [
  { key: 'light', fallback: 'Light', icon: Sun },
  { key: 'dark', fallback: 'Dark', icon: Moon },
  { key: 'system', fallback: 'System', icon: Monitor },
] as const

export function ThemeCommandGroup({ go, close }: { go: (url: string) => void; close: () => void }) {
  const { t } = useTranslation()
  const { setTheme } = useTheme()
  const settings = t('settings.theme.title', { defaultValue: 'Theme settings' })
  return (
    <CommandGroup heading={t('commandPalette.theme', { defaultValue: 'Theme' })}>
      {modes.map(({ key, fallback, icon: Icon }) => {
        const label = t(`theme.${key}`, { defaultValue: fallback })
        return (
          <CommandItem key={key} value={searchValue(label, 'theme ' + key)} onSelect={() => {
            setTheme(key)
            close()
          }}>
            <Icon />
            {label}
          </CommandItem>
        )
      })}
      <CommandItem value={searchValue(settings, 'theme settings appearance')} onSelect={() => go('/settings/theme')}>
        <Palette />
        {settings}
      </CommandItem>
    </CommandGroup>
  )
}
