import type { TlsPreset } from '@/entities/tls'

export function TlsPresetPicker({ presets, value, onChange }: { presets: TlsPreset[]; value: string; onChange: (id: string) => void }) {
  return <label className="block space-y-2 text-sm">
    <span>Выбрать TLS-сертификат</span>
    <select aria-label="TLS-пресет" className="bg-background w-full rounded-md border px-3 py-2"
      value={value} onChange={event => onChange(event.target.value)}>
      <option value="">Создать новый</option>
      {presets.map(item => <option key={item.id} value={item.id}>{item.name} · v{item.revision}</option>)}
    </select>
  </label>
}
