export function pageSelectionState<T>(selected: readonly T[], visible: readonly T[]): boolean | 'indeterminate' {
  const chosen = new Set(selected)
  const count = visible.filter(id => chosen.has(id)).length
  return count === 0 ? false : count === visible.length ? true : 'indeterminate'
}

export function updateVisibleSelection<T>(selected: readonly T[], visible: readonly T[], checked: boolean): T[] {
  const page = new Set(visible)
  return checked ? [...new Set([...selected, ...page])] : selected.filter(id => !page.has(id))
}
