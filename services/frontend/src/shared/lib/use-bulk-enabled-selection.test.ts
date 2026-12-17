import { expect, test } from 'bun:test'
import { eligibleBulkIds } from './use-bulk-enabled-selection'

const rows = [{ id: 2, paused: true }, { id: 7 }, { id: 4, paused: false }, { id: 5, paused: true }]
const isPaused = (row: (typeof rows)[number]) => !!row.paused

test('delete retains selected IDs as submitted; enable and disable use only matching rows in catalog order', () => {
  const selectedIds = [4, 8, 2, 4, 7]
  expect(eligibleBulkIds(rows, selectedIds, isPaused)).toEqual({ delete: selectedIds, enable: [2], disable: [7, 4] })
})

test('no selection cannot affect any row', () => {
  expect(eligibleBulkIds(rows, [], isPaused)).toEqual({ delete: [], enable: [], disable: [] })
})
