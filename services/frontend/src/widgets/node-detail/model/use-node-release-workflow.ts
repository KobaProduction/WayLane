import { useCallback, useMemo, useState } from 'react'
import { readNodeReleaseOperation, sendNodeReleaseOperation, type NodeOperationAction, type NodeOperationIntent } from '@/entities/node'
import { toast } from 'sonner'
import { createReleaseObservationTracker } from './release-observation'
import { createReleaseWorkflow, displayReleaseObservations, initialReleaseWorkflow, type ReleaseAccess } from './release-workflow'

type Transition = ReturnType<typeof createReleaseWorkflow>
type Reload = (uuid: string) => Promise<void>

function useLocalReleaseWorkflow() {
  const [send] = useState(createReleaseWorkflow)
  const [state, setState] = useState(initialReleaseWorkflow)
  const transition = useCallback<Transition>(event => {
    const result = send(event)
    if (result.before !== result.after) setState(result.after)
    return result
  }, [send])
  return { state, transition }
}

function useOperationReader(transition: Transition) {
  const [beginObservation] = useState(createReleaseObservationTracker)
  return useCallback(async (uuid: string) => {
    const isCurrent = beginObservation(uuid)
    try {
      const value = await readNodeReleaseOperation(uuid)
      if (isCurrent()) transition({ type: 'observed', value })
    } catch (error) {
      if (!isCurrent()) return
      transition({ type: 'unavailable', uuid })
      toast.error(error instanceof Error ? error.message : 'Не удалось прочитать операцию узла')
    }
  }, [beginObservation, transition])
}

async function submitOperation(intent: NodeOperationIntent, transition: Transition, reload: Reload) {
  try {
    const receipt = await sendNodeReleaseOperation(intent)
    transition({ type: 'accepted', intent, receipt })
    toast.success(intent.action === 'update' ? 'Обновление узла поставлено в очередь Agent' : 'Переподключение WSS запрошено')
  } catch (error) {
    toast.error(error instanceof Error ? error.message : 'Постановка операции в очередь не подтверждена')
  }
  try {
    await reload(intent.uuid)
  } finally { transition({ type: 'finished', intent }) }
}

function bindConfirmRelease(transition: Transition, access: ReleaseAccess, reload: Reload) {
  return async () => {
    const { before, after } = transition({ type: 'confirm', access })
    if (!before.confirmation) return
    if (!after.submission || before.submission === after.submission) {
      toast.error('Состояние узла или права изменились. Проверьте их и подтвердите операцию заново.')
      return
    }
    await submitOperation(after.submission, transition, reload)
  }
}

export function useNodeReleaseWorkflow(access: ReleaseAccess) {
  const { state, transition } = useLocalReleaseWorkflow()
  const loadNodeLifecycle = useOperationReader(transition)
  const releaseStates = useMemo(() => displayReleaseObservations(state), [state.observed])
  return {
    releaseTarget: state.target, releaseStates, releaseBusy: state.submission !== null, releaseConfirmation: state.confirmation,
    setReleaseTarget: (uuid: string | null) => transition({ type: 'target', uuid }),
    clearReleaseConfirmation: () => transition({ type: 'cancel' }),
    requestRelease: (uuid: string, action: NodeOperationAction, image: string) => transition({ type: 'request', uuid, action, image, access }),
    confirmNodeLifecycle: bindConfirmRelease(transition, access, loadNodeLifecycle),
    loadNodeLifecycle,
  }
}
