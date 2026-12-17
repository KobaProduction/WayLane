function numericVersionParts(version: string) {
  return version
    .trim()
    .replace(/^v/i, '')
    .split(/[\.-]/)
    .filter(part => !isNaN(Number(part)))
    .map(Number)
}

export function compareVersions(current: string, latest: string): number {
  const currentParts = numericVersionParts(current)
  const latestParts = numericVersionParts(latest)
  for (let i = 0; i < Math.max(currentParts.length, latestParts.length); i++) {
    const curr = currentParts[i] || 0
    const lat = latestParts[i] || 0
    if (curr < lat) return -1
    if (curr > lat) return 1
  }
  return 0
}
