import { cn } from '@/lib/utils'
import { usePersistValidationItems } from '@/features/core-editor/components/shared/persist-validation-context'
import { filterValidationListBlockingErrors } from '@/features/core-editor/components/shared/validation-summary'
import { groupValidationIssues, type ValidationSection } from '@/features/core-editor/kit/validation-location'
import { useCoreEditorStore } from '@/features/core-editor/state/core-editor-store'
import { CORE_EDITOR_ADAPTERS } from '@/features/core-editor/kit/core-editor-adapters'
import { CoreEditorViewSwitch } from './core-editor-view-switch'
import { useTranslation } from 'react-i18next'
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'

/** Horizontal section tabs — same spacing and triggers as `_dashboard.nodes` primary tabs. */
export function CoreSectionTabs({ className }: { className?: string }) {
  const { t } = useTranslation()
  const kind = useCoreEditorStore(s => s.kind)
  const active = useCoreEditorStore(s => s.activeSection)
  const setActive = useCoreEditorStore(s => s.setActiveSection)
  const rawPending = useCoreEditorStore(s => s.monacoDirty || s.rawSectionPending)
  const validation = usePersistValidationItems()
  const groups = groupValidationIssues(kind, filterValidationListBlockingErrors(validation))
  const items = CORE_EDITOR_ADAPTERS[kind].sections
  const lastVisual = useRef('inbounds')
  useEffect(() => {
    if (active !== 'advanced') lastVisual.current = active
  }, [active, kind])

  return <CoreEditorSectionTabs
    className={className}
    active={active}
    modeSwitch={<CoreEditorViewSwitch
      mode={active === 'advanced' ? 'json' : 'visual'} disabled={rawPending}
      onChange={next => setActive(next === 'json' ? 'advanced' : lastVisual.current as typeof active)} />}

    onSelect={id => setActive(id as typeof active)}
    label={t('coreEditor.section.label', { defaultValue: 'Section' })}
    items={items.map(item => ({
      id: item.id,
      icon: item.icon,
      label: t(item.labelKey, { defaultValue: item.defaultLabel }),
      count: groups.get(item.id as ValidationSection)?.length ?? 0,
      countLabel: t('coreEditor.diagnostics.errorCount', { count: groups.get(item.id as ValidationSection)?.length ?? 0 }),
      disabled: rawPending && active !== item.id,
    }))}
  />
}

/** Shared accessible tab strip for the PasarGuard editor and engine-specific workspaces. */
export function CoreEditorSectionTabs({ items, active, onSelect, label, className, modeSwitch }: {
  items: ReadonlyArray<{ id: string; label: ReactNode; icon: LucideIcon; count?: number; countLabel?: string; disabled?: boolean }>
  active: string
  onSelect: (id: string) => void
  label: string
  className?: string
  modeSwitch?: ReactNode
}) {
  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey ||
        !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not(:disabled)'))
    const target = event.target instanceof Element ? event.target.closest('[role="tab"]') : null
    const current = tabs.findIndex(tab => tab === target)
    if (current < 0 || !tabs.length) return
    event.preventDefault()
    const rtl = getComputedStyle(event.currentTarget).direction === 'rtl'
    const step = event.key === 'ArrowRight' ? (rtl ? -1 : 1) : (rtl ? 1 : -1)
    const next = event.key === 'Home' ? 0
      : event.key === 'End' ? tabs.length - 1
        : (current + step + tabs.length) % tabs.length
    tabs[next].focus()
    tabs[next].click()
  }

  return <div className={cn('flex w-full items-center border-b px-4', className)}>
    <div className="scrollbar-none flex min-w-0 flex-1 overflow-x-auto" role="tablist" aria-label={label} onKeyDown={handleTabKeyDown}>
      {items.map(item => {
        const Icon = item.icon
        const selected = item.id === active
        return <button key={item.id} type="button" role="tab" aria-selected={selected}
          tabIndex={selected ? 0 : -1} disabled={item.disabled} onClick={() => onSelect(item.id)}
          className={cn('relative shrink-0 px-3 py-2 text-sm font-medium transition-colors disabled:opacity-50',
            selected ? 'border-primary text-foreground border-b-2' : 'text-muted-foreground hover:text-foreground')}>
          <span className="flex items-center gap-1.5 whitespace-nowrap">
            <Icon className="h-4 w-4 shrink-0" aria-hidden />
            {item.label}
            {!!item.count && <span className="text-xs font-medium tabular-nums text-destructive" aria-label={item.countLabel ?? String(item.count)}>({item.count})</span>}
          </span>
        </button>
      })}
    </div>
    {modeSwitch && <div className="shrink-0 border-s ps-2 sm:ps-3">{modeSwitch}</div>}
  </div>
}

/** Non-interactive tab strip matching {@link CoreSectionTabs} (loading / skeleton shell). */
export function CoreSectionTabsPlaceholder({
  kind,
  activeSectionId,
  className,
}: {
  kind: 'xray' | 'wg'
  /** Defaults to the unified Inbounds section for Xray and WireGuard. */
  activeSectionId?: string
  className?: string
}) {
  const { t } = useTranslation()
  const items = CORE_EDITOR_ADAPTERS[kind].sections
  const active = activeSectionId ?? 'inbounds'

  return (
    <div className={cn('flex w-full border-b px-4', className)} role="presentation" aria-busy="true" aria-label={t('coreEditor.section.label', { defaultValue: 'Section' })}>
      <div className="scrollbar-none flex min-w-0 flex-1 overflow-x-auto">
        {items.map(item => {
          const Icon = item.icon
          const isActive = active === item.id
          return (
            <div key={item.id} className={cn('relative shrink-0 px-3 py-2 text-sm font-medium', isActive ? 'border-primary text-foreground border-b-2' : 'text-muted-foreground')}>
              <span className="flex items-center gap-1.5 whitespace-nowrap">
                <Icon className="h-4 w-4 shrink-0" aria-hidden />
                {t(item.labelKey, { defaultValue: item.defaultLabel })}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
