const NODE_UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export function eventSourceNode(nodes: readonly { node_uuid: string }[], requested: string, canListNodes: boolean) {
  const uuid = requested.trim().toLowerCase()
  if (!canListNodes) return NODE_UUID.test(uuid) ? uuid : ''
  if (!uuid) return nodes[0]?.node_uuid ?? ''
  return nodes.some(node => node.node_uuid === uuid) ? uuid : ''
}
