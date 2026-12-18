import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getGetSystemResourceStatsQueryKey } from '@/shared/api/generated'
import { systemVersionQueryOptions } from './use-system-version'

test('all shell version consumers retain one generated resource query even when reading is disabled', () => {
  const allowed = systemVersionQueryOptions(true)
  const denied = systemVersionQueryOptions(false)
  assert.deepEqual(allowed.queryKey, getGetSystemResourceStatsQueryKey())
  assert.deepEqual(denied.queryKey, allowed.queryKey)
  assert.equal(allowed.enabled, true)
  assert.equal(denied.enabled, false)
  assert.equal(allowed.select?.({ uptime_seconds: 10, version: 'v0.31' }), 'v0.31')
})

test('the shell version query retains its cache, retry and explicit refetch policy', () => {
  const options = systemVersionQueryOptions(true)
  assert.equal(options.staleTime, 300_000)
  assert.equal(options.gcTime, 600_000)
  assert.equal(options.retry, 1)
  assert.equal(options.refetchOnWindowFocus, false)
  assert.equal(options.refetchOnReconnect, false)
  assert.equal(options.refetchOnMount, false)
})
