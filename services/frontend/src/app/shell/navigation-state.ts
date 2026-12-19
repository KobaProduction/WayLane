import type { LucideIcon } from 'lucide-react'

type NavigationMatch = { url: string; matchPrefix?: boolean; matchPaths?: readonly string[] }
export type NavigationItem = NavigationMatch & { title: string; icon: LucideIcon; items?: NavigationItem[] }
type NavigationDestination = NavigationItem & { sectionTitle?: string }

const normalized = (path: string) => path.replace(/\/+$/, '') || '/'

function matchesPath(pathname: string, base: string) {
  const path = normalized(base)
  return pathname === path || (path !== '/' && pathname.startsWith(path + '/'))
}

export function navigationItemActive(pathname: string, item: NavigationMatch) {
  const path = normalized(pathname)
  return path === normalized(item.url) || (!!item.matchPrefix && matchesPath(path, item.url))
    || !!item.matchPaths?.some(base => matchesPath(path, base))
}

export function activeNavigationChild(pathname: string, items: readonly NavigationItem[] = []) {
  const path = normalized(pathname)
  return items.find(item => normalized(item.url) === path) ?? items.find(item => navigationItemActive(path, item))
}

export function navigationTrail(pathname: string, items: readonly NavigationItem[]) {
  for (const section of items) {
    const page = activeNavigationChild(pathname, section.items)
    if (page) return { section, page }
  }
  return null
}

export function navigationDestinations(items: readonly NavigationItem[]): NavigationDestination[] {
  return items.flatMap(item => item.items?.length
    ? item.items.map(child => ({ ...child, sectionTitle: item.title }))
    : [item])
}
