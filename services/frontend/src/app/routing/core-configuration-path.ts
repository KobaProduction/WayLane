const oldRoot = '/nodes/cores'
export const coreConfigurationsRoot = '/core-configurations'

export function canonicalCoreConfigurationPath(pathname: string): string {
  return pathname === oldRoot || pathname.startsWith(oldRoot + '/')
    ? coreConfigurationsRoot + pathname.slice(oldRoot.length) : pathname
}

export function isCoreConfigurationEditor(pathname: string): boolean {
  const path = canonicalCoreConfigurationPath(pathname)
  return /^\/core-configurations\/(?!approvals\/?$)[^/]+\/?$/.test(path)
}
