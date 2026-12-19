import { isCoreConfigurationEditor } from '../routing/core-configuration-path'
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator, CommandShortcut } from '@/shared/ui/command'
import { useCommandPaletteStore } from '@/shared/lib/use-command-palette-store'
import { useAdmin } from '@/entities/administrator'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { Suspense, useCallback, useEffect, useMemo, useRef } from 'react'
import { lazyWithChunkRecovery } from '../browser/chunk-recovery'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router'
import { commandCreation, commandNavigation, createRoutes, searchValue, type CommandCreateTarget } from './command-model'
import { ThemeCommandGroup } from './theme-command-group'

const EditorCommandItems = lazyWithChunkRecovery(() => import('./editor-command-items'))

function usePaletteFocus() {
  const previous = useRef<HTMLElement | null>(null)
  const remember = () => {
    const element = document.activeElement
    previous.current = element instanceof HTMLElement && element !== document.body ? element : null
  }
  const restore = (event: Event) => {
    const element = previous.current
    previous.current = null
    if (!element?.isConnected) return
    event.preventDefault()
    element.focus({ preventScroll: true })
  }
  return { remember, restore }
}

export function CommandPalette() {
  const { t } = useTranslation()
  const dir = useDirDetection()
  const paletteFocus = usePaletteFocus()
  const navigate = useNavigate()
  const location = useLocation()
  const { admin } = useAdmin()
  const open = useCommandPaletteStore(s => s.open)
  const setOpen = useCommandPaletteStore(s => s.setOpen)
  const requestCreate = useCommandPaletteStore(s => s.requestCreate)
  const isCoreEditor = isCoreConfigurationEditor(location.pathname)
  const navItems = useMemo(() => commandNavigation(admin), [admin])
  const createItems = useMemo(() => commandCreation(admin), [admin])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.altKey || !(event.metaKey || event.ctrlKey)) return
      if (event.code !== 'KeyK' && event.key !== 'k' && event.key !== 'K') return
      event.preventDefault()
      event.stopPropagation()
      setOpen(value => !value)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [setOpen])

  const go = useCallback(
    (url: string) => {
      setOpen(false)
      if (location.pathname !== url) navigate(url)
    },
    [location.pathname, navigate, setOpen],
  )

  const create = useCallback(
    (target: CommandCreateTarget) => {
      setOpen(false)
      requestCreate(target)
      const url = createRoutes[target]
      if (location.pathname !== url) navigate(url)
    },
    [location.pathname, navigate, requestCreate, setOpen],
  )

  return (
    <CommandDialog open={open} onOpenChange={setOpen} title={t('commandPalette.dialogTitle')}
      onOpenAutoFocus={paletteFocus.remember} onCloseAutoFocus={paletteFocus.restore}>
      <div dir={dir}>
        <CommandInput placeholder={t('commandPalette.placeholder', { defaultValue: 'Search pages, actions, theme…' })} />
        <CommandList>
          <CommandEmpty>{t('commandPalette.empty', { defaultValue: 'No results.' })}</CommandEmpty>
          <CommandGroup heading={t('commandPalette.navigate', { defaultValue: 'Navigate' })}>
            {navItems.map(item => {
              const label = t(item.title)
              const section = item.sectionTitle ? t(item.sectionTitle) : undefined
              return (
                <CommandItem key={item.url} value={searchValue(label, section, item.title, item.url, 'navigate')} onSelect={() => go(item.url)}>
                  <item.icon />
                  {label}
                </CommandItem>
              )
            })}
          </CommandGroup>
          {createItems.length > 0 && (
            <>
              <CommandSeparator />
              <CommandGroup heading={t('commandPalette.create', { defaultValue: 'Create' })}>
                {createItems.map(item => {
                  const label = t(item.title)
                  return (
                    <CommandItem key={item.target} value={searchValue(label, item.title, item.target, 'create', 'new', 'add')} onSelect={() => create(item.target)}>
                      <item.icon />
                      {label}
                    </CommandItem>
                  )
                })}
              </CommandGroup>
            </>
          )}
          <CommandSeparator />
          <ThemeCommandGroup go={go} close={() => setOpen(false)} />
          {open && isCoreEditor && <Suspense fallback={null}><EditorCommandItems close={() => setOpen(false)} /></Suspense>}
        </CommandList>
      </div>
      <div className="text-muted-foreground flex items-center justify-end border-t px-3 py-2 text-xs">
        <CommandShortcut>⌘K</CommandShortcut>
      </div>
    </CommandDialog>
  )
}
