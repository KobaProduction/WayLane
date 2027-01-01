export type ProxyAccount = { user: string; pass: string; source?: number }
export type ProxyEdit = { source?: number; username?: string; password?: string }

export function accountEdits(accounts: ProxyAccount[]): ProxyEdit[] | null {
  if (!accounts.length) return null
  const names = new Set<string>()
  const encoder = new TextEncoder()
  for (const { user, pass, source } of accounts) {
    if (source === undefined && (!user || !pass)) return null
    if (encoder.encode(user).length > 255 || encoder.encode(pass).length > 255) return null
    if (user && names.has(user)) return null
    if (user) names.add(user)
  }
  return accounts.map(({ user, pass, source }) => ({ source, username: user || undefined, password: pass || undefined }))
}

function randomIndex(max: number) {
  return crypto.getRandomValues(new Uint32Array(1))[0] % max
}

function token(length: number) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  return Array.from({ length }, () => alphabet[randomIndex(alphabet.length)]).join('')
}

export function generateMixedAccountCredentials() {
  return { user: token(10), pass: token(20) }
}
