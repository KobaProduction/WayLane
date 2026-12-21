const transportNames: Readonly<Record<string, string>> = {
  tcp: 'TCP', kcp: 'mKCP', ws: 'WebSocket', h2: 'HTTP/2', grpc: 'gRPC', httpupgrade: 'HTTPUpgrade',
  xhttp: 'XHTTP', splithttp: 'SplitHTTP', xdrive: 'XDrive', masque: 'MASQUE', raw: 'RAW (TCP)',
}

export function transportOptions(values: readonly string[]) {
  return values.map(value => ({ value, label: Object.prototype.hasOwnProperty.call(transportNames, value) ? transportNames[value] : value }))
}

export function securityOptions(values: readonly string[], none: string, unavailableReality?: string) {
  return values.map(value => {
    if (value === 'reality' && unavailableReality) return { value, label: unavailableReality, disabled: true }
    return { value, label: value === 'none' ? none : value.toUpperCase() }
  })
}
