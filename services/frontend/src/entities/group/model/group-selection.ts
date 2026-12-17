export function areVisibleGroupsSelected(selected: readonly number[], visible: readonly number[]): boolean {
  const ids = new Set(selected)
  return visible.length > 0 && visible.every(id => ids.has(id))
}

export function updateVisibleGroupSelection(selected: readonly number[], visible: readonly number[], select: boolean): number[] {
  const ids = new Set(visible)
  return select ? [...new Set([...selected, ...visible])] : selected.filter(id => !ids.has(id))
}
