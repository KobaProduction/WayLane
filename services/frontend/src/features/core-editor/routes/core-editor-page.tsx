import type { ComponentType } from 'react'
import { useParams, useSearchParams } from 'react-router'
import { resolveCoreEditorEngine, type CoreEditorEngineId } from '../kit/core-editor-adapters'
import BlazeCoreEditorAdapter from './blazecore-editor-adapter'
import PasarGuardCoreAdapter from './pasarguard-core-adapter'

const ROUTE_ADAPTERS: Record<CoreEditorEngineId, ComponentType> = {
  xray: PasarGuardCoreAdapter,
  wg: PasarGuardCoreAdapter,
  blazecore: BlazeCoreEditorAdapter,
}

/** Single route entry. Engine identity selects an adapter; every adapter renders the same Core Editor workspace. */
export default function CoreEditorPage() {
  const { coreId } = useParams<{ coreId: string }>()
  const [searchParams] = useSearchParams()
  const engine = resolveCoreEditorEngine(coreId, searchParams.get('engine'))
  const Adapter = ROUTE_ADAPTERS[engine]
  return <Adapter key={engine + ':' + (coreId ?? 'new')} />
}
