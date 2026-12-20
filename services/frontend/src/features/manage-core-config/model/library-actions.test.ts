import { expect, test } from 'bun:test'
import type { ConfigurationOption } from '@/entities/core-config'
import { removeConfigurations, submitLibraryAction } from './library-actions'

const numeric: ConfigurationOption = { id: '17', name: 'West', engine: 'xray' }
const saved = {
  id: '782baba2-2b5c-4060-9073-fe0d7dc3c7c4', name: 'East', revision: 1,
  native_summary: { listener_count: 2 }, editor_format: 'json-v1' as const,
}
const native: ConfigurationOption = { id: saved.id, name: saved.name, engine: 'blazecore', saved }

test('an incomplete saved document cannot be submitted as a numeric core or trigger a partial delete', async () => {
  const incomplete = { ...native, saved: undefined }
  await expect(submitLibraryAction({ kind: 'delete', items: [native, incomplete] }, '')).rejects.toThrow('Invalid Xray profile')
  await expect(submitLibraryAction({ kind: 'copy', item: incomplete }, 'test')).rejects.toThrow('Invalid Xray profile')
})

test('rejects a mismatched revision or repeated target before running any deletion', async () => {
  const invalid = { ...native, saved: { ...saved, revision: 0 } }
  await expect(submitLibraryAction({ kind: 'delete', items: [numeric, invalid] }, '')).rejects.toThrow('Invalid saved document')
  await expect(submitLibraryAction({ kind: 'delete', items: [numeric, numeric] }, '')).rejects.toThrow('Duplicate selection')
})

test('only unsuccessful deletions stay selected for a retry', async () => {
  const other = { ...numeric, id: '18' }
  const attempts: string[] = []
  const failed = await removeConfigurations([numeric, native, other], item => async () => {
    attempts.push(item.id)
    if (item === native) throw new Error('Revision changed')
  })
  expect(attempts).toEqual(['17', native.id, '18'])
  expect(failed).toEqual([native])
})
