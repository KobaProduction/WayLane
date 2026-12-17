import { describe, expect, test } from 'bun:test'
import { roleLimitsFromApi, roleLimitsToApi } from '../limits'

describe('role and administrator limit forms', () => {
  test('round trips every limit, converting only timeout and expiration fields to days', () => {
    const limits = {
      max_users: 0,
      data_limit_min: 128,
      data_limit_max: 1024,
      expire_min: 86400,
      expire_max: 172800,
      min_hwid_per_user: 1,
      max_hwid_per_user: 2,
      on_hold_timeout_min: 259200,
      on_hold_timeout_max: 345600,
    }
    const form = roleLimitsFromApi(limits)
    expect(form.expire_days_min).toBe(1)
    expect(form.on_hold_timeout_days_max).toBe(4)
    expect(roleLimitsToApi(form, 'role')).toEqual(limits)
    expect(roleLimitsToApi(form, 'overrides')).toEqual(limits)
  })

  test('roles omit blank values but overrides send explicit clears; zero is never empty', () => {
    const form = { ...roleLimitsFromApi(), max_users: '0', expire_days_min: 0, on_hold_timeout_days_min: '0.5', data_limit_max: '' }
    expect(roleLimitsToApi(form, 'role')).toEqual({ max_users: 0, expire_min: 0, on_hold_timeout_min: 43200 })
    expect(roleLimitsToApi(form, 'overrides')).toEqual({
      max_users: 0,
      data_limit_min: null,
      data_limit_max: null,
      expire_min: 0,
      expire_max: null,
      min_hwid_per_user: null,
      max_hwid_per_user: null,
      on_hold_timeout_min: 43200,
      on_hold_timeout_max: null,
    })
  })

  test('blank, missing and non-finite fields never become zero', () => {
    expect(roleLimitsToApi({ data_limit_min: '  ', expire_days_max: Infinity, max_users: 'bad' }, 'role')).toEqual({})
    expect(roleLimitsToApi(undefined, 'overrides').expire_min).toBeNull()
  })
})
