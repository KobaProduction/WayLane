function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object'
}

function lines(value: unknown, path = ''): string[] {
  if (typeof value === 'string') return [path ? `${path}: ${value}` : value]
  if (Array.isArray(value)) return value.flatMap((item, index) => lines(item, `${path}[${index}]`))
  if (!isRecord(value)) return []
  return Object.entries(value).flatMap(([key, item]) => lines(item, path ? `${path}.${key}` : key))
}

export function validationDescription(error: unknown): string | undefined {
  if (!isRecord(error)) return undefined
  const response = isRecord(error.response) ? error.response : undefined
  for (const data of [error.data, response?.data, response?._data]) {
    if (!isRecord(data) || !data.detail) continue
    const description = lines(data.detail).join(', ')
    if (description) return description
  }
  return typeof error.message === 'string' && error.message ? error.message : undefined
}
