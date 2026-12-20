export function inboundSelection(options: string[], selected: string[], search: string) {
  const filter = search.trim().toLowerCase()
  const visible = options.filter(tag => tag.toLowerCase().includes(filter))
  const checked = new Set(selected)
  const all = visible.length > 0 && visible.every(tag => checked.has(tag))
  function toggle(tags: string[], add: boolean) {
    const next = new Set(selected)
    for (const tag of tags) {
      if (add) next.add(tag)
      else next.delete(tag)
    }
    return [...next]
  }
  return { visible, checked, all, toggle }
}
