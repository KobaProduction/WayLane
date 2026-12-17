import { NodeXrayUsage, NodeXrayApplyStatus, type NodeRegistration } from '@/entities/node'
import { NodeTLSBindings } from '@/features/manage-node-tls'
import { NodeXrayRuntimeControls, NodeXrayCoreAssignment, NodeXrayClientManagement } from '@/features/manage-node-xray'
import { Button } from '@/shared/ui/button'
import type { RegistryXray } from './node-registry-panel-state'

type XraySectionProps = { node: NodeRegistration; detailTab: 'xray' | 'tls'; canBindTLS: boolean; xray: RegistryXray }

function refreshXraySection(xray: RegistryXray, uuid: string, tab: XraySectionProps['detailTab']) {
  void xray.readXray(uuid)
  if (tab === 'xray') {
    void xray.readXrayInbounds(uuid)
    void xray.readManagedInbounds(uuid)
    void xray.readXrayUsage(uuid)
  }
  if (tab === 'tls') void xray.refreshTLSBindings(uuid)
}

export function NodeRegistryXraySection({ node, detailTab, canBindTLS, xray }: XraySectionProps) {
  const {
    xrayTarget, xrayStates, xrayUsageStates, xrayVersion, setXrayVersion, xrayRegion, setXrayRegion, xrayConfig, setXrayConfig,
    xrayBusy, xrayInboundTag, setXrayInboundTag, xrayInboundStates, managedInboundStates, xrayUsersJSON, setXrayUsersJSON,
    editorCoreIds, setEditorCoreIds, editorCores, tlsPresetId, setTlsPresetId, tlsInboundTag, setTlsInboundTag, agentTLSBindings,
    tlsPresetChoices, readXray, readXrayUsage, changeManagedInbound, applyEditorCore, synchronizeEditorRouting, bindExistingTLS,
    demoXray, changeXray, synchronizeInboundUsers,
  } = xray
  return (
    <div className="min-w-0 w-full space-y-2 border-t pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => refreshXraySection(xray, node.node_uuid, detailTab)} disabled={!node.capabilities?.includes('xray.protobuf.binary')}>Обновить данные Xray</Button>
        <NodeXrayApplyStatus current={xrayStates[node.node_uuid]} />
      </div>
      {xrayTarget === node.node_uuid && (
        <div className="space-y-2">
          {detailTab === 'xray' && <div className="space-y-4">
            <NodeXrayCoreAssignment
              cores={editorCores}
              selectedCoreId={editorCoreIds[node.node_uuid] ?? ''}
              onCoreChange={value => setEditorCoreIds(previous => ({ ...previous, [node.node_uuid]: value }))}
              current={xrayStates[node.node_uuid]}
              busy={xrayBusy}
              onApply={() => void applyEditorCore(node.node_uuid)}
              onApplyRouting={() => void synchronizeEditorRouting(node.node_uuid)}
            />
          </div>}
          {detailTab === 'tls' && <NodeTLSBindings
            bindings={agentTLSBindings[node.node_uuid] ?? []}
            presets={tlsPresetChoices}
            inboundTag={tlsInboundTag}
            onInboundTagChange={setTlsInboundTag}
            selectedPresetId={tlsPresetId}
            onPresetChange={setTlsPresetId}
            canBind={canBindTLS}
            busy={xrayBusy}
            configured={Boolean(xrayStates[node.node_uuid]?.configured)}
            onBind={() => void bindExistingTLS(node.node_uuid)}
          />}
          {detailTab === 'xray' && <NodeXrayClientManagement
            inbounds={xrayInboundStates[node.node_uuid] ?? []}
            managedInboundTags={managedInboundStates[node.node_uuid]}
            runtime={xrayStates[node.node_uuid]}
            inboundTag={xrayInboundTag}
            onInboundTagChange={setXrayInboundTag}
            usersJson={xrayUsersJSON}
            onUsersJsonChange={setXrayUsersJSON}
            busy={xrayBusy}
            onManageInbound={(tag, enabled) => void changeManagedInbound(node.node_uuid, tag, enabled)}
            onSyncUsers={() => void synchronizeInboundUsers(node.node_uuid)}
          />}
          {detailTab === 'xray' && <NodeXrayRuntimeControls
            imageVersion={xrayVersion}
            region={xrayRegion}
            configuration={xrayConfig}
            configured={Boolean(xrayStates[node.node_uuid]?.configured)}
            busy={xrayBusy}
            onImageVersionChange={setXrayVersion}
            onRegionChange={setXrayRegion}
            onConfigurationChange={setXrayConfig}
            onGenerateSample={demoXray}
            onCommand={action => void changeXray(node.node_uuid, action)}
            onRefresh={() => void readXray(node.node_uuid)}
          />}
          {detailTab === 'xray' && <NodeXrayUsage
            data={xrayUsageStates[node.node_uuid]}
            busy={xrayBusy}
            onRefresh={() => void readXrayUsage(node.node_uuid)}
          />}
        </div>
      )}
    </div>
  )
}
