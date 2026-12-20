export function SavedDocumentVersion({ item }: { item: { id: string; revision: number } }) {
  return <span className="break-all font-mono text-xs text-muted-foreground" dir="ltr">BlazeCore · {item.id} · v{item.revision}</span>
}
