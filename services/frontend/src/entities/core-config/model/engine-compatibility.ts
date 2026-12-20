import type { Metadata } from '@/shared/api/generated'

export type XrayCompatibility = Pick<Metadata, 'xray_compatible' | 'xray_warnings'>
