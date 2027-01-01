package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/gorilla/websocket"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
	"math"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type binaryStream interface {
	Send(*controlEnvelope) error
	Recv() (*controlEnvelope, error)
	Close() error
}
type wsControlStream struct {
	ws      *websocket.Conn
	writeMu sync.Mutex
}

func (s *wsControlStream) Send(e *controlEnvelope) error {
	data, err := e.MarshalBinary()
	if err != nil {
		return err
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_ = s.ws.SetWriteDeadline(time.Now().Add(8 * time.Second))
	return s.ws.WriteMessage(websocket.BinaryMessage, data)
}
func (s *wsControlStream) Recv() (*controlEnvelope, error) {
	_ = s.ws.SetReadDeadline(time.Now().Add(55 * time.Second))
	kind, data, err := s.ws.ReadMessage()
	if err != nil {
		return nil, err
	}
	if kind != websocket.BinaryMessage {
		return nil, errors.New("text WS frame prohibited")
	}
	var msg controlEnvelope
	if err := msg.UnmarshalBinary(data); err != nil {
		return nil, err
	}
	return &msg, nil
}
func (s *wsControlStream) Close() error { return s.ws.Close() }

func newControlMessage(uuid, kind, core string, generation uint64, payload map[string]any) (*controlEnvelope, error) {
	random := make([]byte, 16)
	if _, err := rand.Read(random); err != nil {
		return nil, err
	}
	msg := &controlEnvelope{ProtocolVersion: 1, NodeUUID: uuid, MessageID: fmt.Sprintf("%x", random),
		Kind: kind, CoreID: core, Generation: generation}
	if payload != nil {
		p, err := structpb.NewStruct(payload)
		if err != nil {
			return nil, err
		}
		msg.Payload = p
	}
	return msg, nil
}

// A full peer replacement can coincide with a large proxy report. Never
// truncate a counter walk or discard pending withdrawals on frame overflow.
func blazeAccessMessage(uuid string, generation uint64, payload map[string]any) (*controlEnvelope, error) {
	msg, err := newControlMessage(uuid, blazeAccessKind, blazeCoreID, generation, payload)
	if err != nil || payload["peer_usage"] == nil {
		return msg, err
	}
	// Reserve space for the envelope (fixed kind, UUIDs, generation and field tags).
	if proto.Size(msg.Payload) > maxControlFrameBytes-256 {
		delete(payload, "peer_usage")
		payload["peer_usage_gap"] = true
		return newControlMessage(uuid, blazeAccessKind, blazeCoreID, generation, payload)
	}
	return msg, nil
}

func wsControlConnect(ctx context.Context, origin string, ident identity) (binaryStream, error) {
	dialer := websocket.Dialer{HandshakeTimeout: 8 * time.Second, Subprotocols: []string{"waylane.pb.v1"}}
	return wsControlConnectWithDialer(ctx, origin, ident, &dialer)
}

// The test harness can supply its trusted local test CA. Runtime always
// uses the standard TLS verifier and never downgrades to plaintext.
func wsControlConnectWithDialer(ctx context.Context, origin string, ident identity, dialer *websocket.Dialer) (binaryStream, error) {
	origin, err := panelOrigin(origin)
	if err != nil {
		return nil, err
	}
	panel, err := url.Parse(origin)
	if err != nil {
		return nil, err
	}
	panel.Scheme = "wss"
	panel.Path = "/api/node-control/control/ws"
	panel.RawQuery = url.Values{"node_uuid": []string{ident.UUID}}.Encode()
	headers := http.Header{"X-Node-Secret": []string{ident.Secret}}
	conn, resp, err := dialer.DialContext(ctx, panel.String(), headers)
	if err != nil {
		if resp != nil {
			return nil, fmt.Errorf("binary WS HTTP %d: %w", resp.StatusCode, err)
		}
		return nil, err
	}
	if conn.Subprotocol() != "waylane.pb.v1" {
		conn.Close()
		return nil, errors.New("binary WS protocol rejected")
	}
	conn.SetReadLimit(maxControlFrameBytes)
	return &wsControlStream{ws: conn}, nil
}

func normalizeControlNumbers(value any) any {
	switch item := value.(type) {
	case map[string]any:
		for key, nested := range item {
			item[key] = normalizeControlNumbers(nested)
		}
		return item
	case []any:
		for i, nested := range item {
			item[i] = normalizeControlNumbers(nested)
		}
		return item
	case float64:
		// Avoid float-to-int overflow and precision loss.
		if item >= -9007199254740991 && item <= 9007199254740991 && math.Trunc(item) == item {
			return int64(item)
		}
		return item
	default:
		return item
	}
}

const xrayPrivateTLSCapability = "xray.private-tls.v1"

func controlDesiredFromPayload(payload *structpb.Struct) (xrayDesired, error) {
	if payload == nil {
		return xrayDesired{}, errors.New("missing desired payload")
	}
	// Protobuf Struct numbers are doubles. Decode integral values as JSON
	// integers before passing them to existing typed Xray DTOs (generation,
	// TLS revision, listen_port), rather than producing 1.0 for an int field.
	raw, err := json.Marshal(normalizeControlNumbers(payload.AsMap()))
	if err != nil {
		return xrayDesired{}, err
	}
	var desired xrayDesired
	// Reject retired detached tls_certificates rather than applying a partial profile.
	if err := decodeCommand(raw, &desired); err != nil {
		return xrayDesired{}, err
	}
	if !desired.Configured || desired.Generation < 1 || desired.Generation > 1<<53 {
		return xrayDesired{}, errors.New("invalid desired generation")
	}
	return desired, nil
}
func controlTelemetryPayload(state string) (map[string]any, error) {
	capabilities := []string{cpuCapability, xrayPrivateTLSCapability, coreRuntimeCapability, coreProgressCapability, corePowerCapability, corePrepareCapability, corePrepareConfigCapability, connectionCapability, latencyCapability, "core.logs.v1", "docker.rootless.inspect", "xray.protobuf.binary", "xray.stats.readonly"}
	if xraySubscriptionSyncSupported() {
		capabilities = append(capabilities, xraySubscriptionSyncCapability)
	}
	if client, err := agentReleaseClient(); err == nil {
		client.CloseIdleConnections()
		check, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		if _, err := readAgentRelease(check); err == nil {
			capabilities = append(capabilities, "node.release.v1", "node.reconnect.v1")
		}
		cancel()
	}
	if blazeDriverSupported() {
		capabilities = append(capabilities, blazeCapability, blazeManagementCapability, blazeAccessCapability, blazeProfileCapability, blazeReleaseSelectionCapability, blazeNativeCapability, blazeDocumentCapability, blazeSwapCapability, blazeTaggedCapability, blazeRealityXHTTPCapability, blazePeerCapability, blazeUsageCapability, blazePeerUsageCapability, blazePeerSiteCapability)
	}
	check, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	image, agent, supportsGrant := readAgentVersions(check)
	if supportsGrant {
		capabilities = append(capabilities, "node.ghcr-pull.v1")
	}
	nodeVersion := strings.TrimPrefix(strings.TrimPrefix(version, "node-v"), "agent-v")
	raw, err := json.Marshal(map[string]any{"node_version": nodeVersion,
		"node_image":      image,
		"capabilities":    capabilities,
		"machine_metrics": collectNodeRuntimeMetrics(state)})
	if err != nil {
		return nil, err
	}
	var result map[string]any
	err = json.Unmarshal(raw, &result)
	if err == nil {
		addPublicAddresses(result)
		if metrics, ok := result["machine_metrics"].(map[string]any); ok {
			if agent != "" {
				metrics["agent_version"] = agent
			}
			ips := []any{}
			for _, address := range internalAddresses() {
				ips = append(ips, address)
			}
			metrics["internal_ips"] = ips
		}
	}
	return result, err
}
func runControlStream(ctx context.Context, stream binaryStream, ident identity, state, socket string) error {
	return runControlStreamDrivers(ctx, stream, ident, state, controlDrivers(state, socket))
}

func controlDrivers(state, socket string) map[string]coreDriver {
	drivers := map[string]coreDriver{
		"xray/default": &xrayCoreDriver{socket: socket, stateDir: state},
	}
	// BlazeCore availability depends on the supported image platform, not
	// the Panel environment. Registration never starts a child.
	if blazeDriverSupported() {
		drivers[blazeCoreID] = &blazeCoreDriver{engine: newBlazeRuntime(state, socket), stateDir: state}
	}
	return drivers
}

// Only registered core drivers may receive desired-state updates; each
// driver owns its independent lifecycle and state.
func runControlStreamDrivers(ctx context.Context, stream binaryStream, ident identity, state string, drivers map[string]coreDriver) error {
	defer stream.Close()
	hello, err := newControlMessage(ident.UUID, "hello", "", 0, nil)
	if err != nil {
		return err
	}
	if err := stream.Send(hello); err != nil {
		return err
	}
	var logs logSubscription
	defer logs.stop()
	var sender sync.Mutex
	send := func(msg *controlEnvelope) error {
		sender.Lock()
		defer sender.Unlock()
		return stream.Send(msg)
	}
	var releaseReportMu sync.Mutex
	var lastReleaseReport string
	var controlHelloAccepted atomic.Bool
	var runtimeNegotiated atomic.Bool
	var progressEnabled bool
	var powerEnabled, latencyEnabled bool
	var connectionsOnce sync.Once
	sendReleaseReport := func() error {
		if !controlHelloAccepted.Load() {
			return nil
		}
		check, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		status, err := readAgentRelease(check)
		if err != nil || !releaseOperationUUID.MatchString(status.OperationID) {
			return nil // Existing manual Core traffic must survive a stale Agent status endpoint.
		}
		if status.awaitingWSSProof() {
			if confirmAgentReleaseWSS(check, status) == nil {
				// Read the terminal status on the next telemetry tick if Agent
				// has not yet persisted it. Never claim completion in Node.
				status, _ = readAgentRelease(check)
			}
		}
		if status.OperationID == "" || imageRepository(status.Image) == "" {
			return nil
		}
		payload := map[string]any{
			"operation_id": status.OperationID, "image": status.Image,
			"previous_image": status.PreviousImage, "status": status.Status,
			"phase": status.Phase, "progress": status.Progress,
			"error_code": status.ErrorCode,
		}
		// Repeated ticks do not resend unchanged terminal/progress reports.
		// A fresh WSS session starts with an empty dedupe key, so it can
		// recover a report lost during the previous connection.
		key := fmt.Sprintf("%s/%s/%s/%d/%s", status.OperationID, status.Status,
			status.Phase, status.Progress, status.ErrorCode)
		releaseReportMu.Lock()
		defer releaseReportMu.Unlock()
		if key == lastReleaseReport {
			return nil
		}
		message, err := newControlMessage(ident.UUID, "node_action_report", "node/runtime", 0, payload)
		if err != nil {
			return err
		}
		if err = send(message); err != nil {
			return err
		}
		lastReleaseReport = key
		return nil
	}
	blazeOfficialSupported := officialBlazeDriverSupported(drivers)
	prepareCtx, cancelPrepare := context.WithCancel(ctx)
	defer cancelPrepare()
	preparing := make(chan struct{}, 1)
	probing := make(chan struct{}, 1)
	xrayJobs := newXrayReleaseStream(ctx, ident.UUID, drivers, send)
	defer xrayJobs.close()
	var cpuEnabled atomic.Bool
	var cpu cpuSampler
	sendTelemetry := func() error {
		payload, err := controlTelemetryPayload(state)
		if err != nil {
			return err
		}
		if cpuEnabled.Load() {
			cpu.observe(payload)
		}
		if !runtimeNegotiated.Load() {
			if metrics, ok := payload["machine_metrics"].(map[string]any); ok {
				delete(metrics, "agent_version")
				delete(metrics, "internal_ips")
			}
		}
		if blazeOfficialSupported {
			capabilities, _ := payload["capabilities"].([]any)
			payload["capabilities"] = append(capabilities, blazeOfficialImageCapability, "ghcr.pull.v1")
		}
		if xrayJobs.supported() {
			capabilities, _ := payload["capabilities"].([]any)
			payload["capabilities"] = append(capabilities, xrayReleaseCapability, xrayReleaseObserveCapability)
		}
		msg, err := newControlMessage(ident.UUID, "telemetry", "", 0, payload)
		if err != nil {
			return err
		}
		return send(msg)
	}
	var blazeAccessNegotiated atomic.Bool
	var blazeProfileNegotiated atomic.Bool
	var blazeNativeNegotiated atomic.Bool
	var blazeDocumentNegotiated atomic.Bool
	var blazeOfficialNegotiated bool
	var blazeTaggedNegotiated atomic.Bool
	var blazeUsageNegotiated, peerUsageNegotiated atomic.Bool
	var peersNegotiated atomic.Bool
	var peerParts peerAssembly
	sendBlazeAccess := func() error {
		if !blazeAccessNegotiated.Load() {
			return nil
		}
		driver, ok := drivers[blazeCoreID].(*blazeCoreDriver)
		if !ok {
			return nil
		}
		check, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		generation, payload, err := driver.ReadAccess(check)
		if err != nil || payload == nil {
			return nil
		}
		if !peerUsageNegotiated.Load() || !peersNegotiated.Load() {
			delete(payload, "peer_traffic_ready")
			delete(payload, "peer_usage")
			delete(payload, "peer_usage_gap")
		}
		if !peersNegotiated.Load() {
			delete(payload, "peer_document_revision")
			delete(payload, "peer_sync_id")
			delete(payload, "peer_profile_revision")
		}
		if !blazeTaggedNegotiated.Load() {
			delete(payload, "scopes")
		} else if !blazeUsageNegotiated.Load() {
			omitScopeUsage(payload)
		}
		if !blazeProfileNegotiated.Load() {
			delete(payload, "applied_sync_id")
		}
		message, err := blazeAccessMessage(ident.UUID, generation, payload)
		if err != nil {
			return err
		}
		if err := send(message); err != nil {
			return err
		}
		driver.peerUsageSent(payload)
		return nil
	}
	stop := make(chan struct{})
	defer close(stop)
	go func() {
		ticker := time.NewTicker(15 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-stop:
				return
			case <-ctx.Done():
				return
			case <-ticker.C:
				if err := sendTelemetry(); err != nil {
					return
				}
				if err := sendReleaseReport(); err != nil {
					return
				}
				// Keep statistics on the existing authenticated binary WSS.
				// A missing/disabled StatsService must not interrupt heartbeat or
				// cause a spurious Node reconnect. Never use counter reset.
				if xray, registered := drivers["xray/default"].(*xrayCoreDriver); registered {
					if traffic, err := xray.readTraffic(ctx); err == nil && traffic != nil {
						usage, encodeErr := newControlMessage(ident.UUID, "usage", "xray/default", 0, traffic)
						if encodeErr == nil && send(usage) != nil {
							return
						}
					}
				}
				if err := sendBlazeAccess(); err != nil {
					return
				}
				// Receive-side liveness: server replies with a binary pong
				// so idle connections do not hit the read deadline.
				ping, err := newControlMessage(ident.UUID, "ping", "", 0, nil)
				if err != nil || send(ping) != nil {
					return
				}
			}
		}
	}()
	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		reply, err := stream.Recv()
		if err != nil {
			return err
		}
		if reply.NodeUUID != ident.UUID || reply.ProtocolVersion != controlProtocolVersion {
			return errors.New("panel binary identity mismatch")
		}
		switch reply.Kind {
		case "hello_ack":
			controlHelloAccepted.Store(true)
			xrayJobs.negotiate(reply)
			// A downgraded/older Panel has no access lane. Keep lifecycle
			// and other Core traffic functional, and let leases expire.
			supported := false
			profiles := false
			native := false
			document := false
			swap := false
			connections := false
			blazeOfficialNegotiated = false
			runtimeNegotiated.Store(false)
			cpuEnabled.Store(false)
			progressEnabled = false
			powerEnabled = false
			latencyEnabled = false
			blazeTaggedNegotiated.Store(false)
			blazeUsageNegotiated.Store(false)
			peerUsageNegotiated.Store(false)
			peersNegotiated.Store(false)
			if reply.Payload != nil {
				for _, capability := range reply.Payload.GetFields()["server_capabilities"].GetListValue().GetValues() {
					if capability.GetStringValue() == cpuCapability {
						cpuEnabled.Store(true)
					}
					if capability.GetStringValue() == latencyCapability {
						latencyEnabled = true
					}
					if capability.GetStringValue() == connectionCapability {
						connections = true
					}
					if capability.GetStringValue() == coreProgressCapability {
						progressEnabled = true
					}
					if capability.GetStringValue() == corePowerCapability {
						powerEnabled = true
					}
					if capability.GetStringValue() == coreRuntimeCapability {
						runtimeNegotiated.Store(true)
					}
					if capability.GetStringValue() == blazePeerCapability {
						peersNegotiated.Store(true)
					}
					if capability.GetStringValue() == blazePeerUsageCapability {
						peerUsageNegotiated.Store(true)
					}
					if capability.GetStringValue() == blazeUsageCapability {
						blazeUsageNegotiated.Store(true)
					}
					if capability.GetStringValue() == blazeTaggedCapability {
						blazeTaggedNegotiated.Store(true)
					}
					if capability.GetStringValue() == blazeOfficialImageCapability {
						blazeOfficialNegotiated = blazeOfficialSupported
					}
					if capability.GetStringValue() == blazeAccessCapability {
						supported = true
					}
					if capability.GetStringValue() == blazeProfileCapability {
						profiles = true
					}
					if capability.GetStringValue() == blazeNativeCapability {
						native = true
					}
					if capability.GetStringValue() == blazeDocumentCapability {
						document = true
					}
					if capability.GetStringValue() == blazeSwapCapability {
						swap = true
					}
				}
			}
			blazeAccessNegotiated.Store(supported)
			blazeProfileNegotiated.Store(supported && profiles)
			blazeNativeNegotiated.Store(supported && profiles && native)
			blazeDocumentNegotiated.Store(supported && profiles && document && swap)
			if err := sendTelemetry(); err != nil {
				return err
			}
			if err := sendReleaseReport(); err != nil {
				return err
			}
			if connections {
				connectionsOnce.Do(func() { go reportConnections(prepareCtx, ident.UUID, drivers, send) })
			}
		case "ack", "pong":
		case "node_action":
			if reply.CoreID != "node/runtime" || reply.Generation < 1 || reply.Payload == nil {
				return errors.New("unsupported Node operation")
			}
			var input struct {
				OperationID   string `json:"operation_id"`
				Action        string `json:"action"`
				Image         string `json:"image"`
				Repository    string `json:"repository"`
				Username      string `json:"username"`
				Password      string `json:"password"`
				RegistryToken string `json:"registry_token,omitempty"`
			}
			raw, marshalErr := json.Marshal(reply.Payload.AsMap())
			if marshalErr != nil || json.Unmarshal(raw, &input) != nil || !releaseOperationUUID.MatchString(input.OperationID) {
				return errors.New("invalid pinned Node operation")
			}
			if input.Action == "reconnect" {
				report, reportErr := newControlMessage(ident.UUID, "node_action_report", "node/runtime", reply.Generation,
					map[string]any{"operation_id": input.OperationID, "status": "running", "phase": "reconnecting", "progress": 50})
				if reportErr != nil || send(report) != nil {
					return errors.New("Node reconnect acknowledgement unavailable")
				}
				return errors.New("operator-requested WSS reconnect")
			}
			if input.Action != "update" || imageRepository(input.Image) == "" {
				return errors.New("invalid immutable Node update target")
			}
			jobCtx, cancel := context.WithTimeout(ctx, 7*time.Second)
			job, updateErr := submitAgentRelease(jobCtx, input.OperationID, input.Image, registryPullCredential{
				Repository: input.Repository, Username: input.Username, Password: input.Password, RegistryToken: input.RegistryToken,
			})
			if updateErr != nil {
				// The requester may die after Agent accepted the operation.
				// Probe the durable Agent journal before classifying a lost HTTP
				// response; never record a definitive failure on uncertainty.
				if observed, probeErr := readAgentRelease(jobCtx); probeErr == nil &&
					observed.OperationID == input.OperationID && observed.Image == input.Image {
					job, updateErr = observed, nil
				}
			}
			cancel()
			if updateErr != nil {
				message, createErr := newControlMessage(ident.UUID, "node_action_report", "node/runtime", reply.Generation,
					map[string]any{"operation_id": input.OperationID, "image": input.Image,
						"status": "running", "phase": "request", "progress": 0, "error_code": "request_uncertain"})
				if createErr == nil {
					_ = send(message)
				}
				continue
			}
			message, createErr := newControlMessage(ident.UUID, "node_action_report", "node/runtime", reply.Generation,
				map[string]any{"operation_id": job.OperationID, "image": job.Image,
					"previous_image": job.PreviousImage, "status": job.Status,
					"phase": job.Phase, "progress": job.Progress, "error_code": job.ErrorCode})
			if createErr == nil {
				_ = send(message)
			}
		case xrayReleaseKind:
			if err := xrayJobs.dispatch(reply); err != nil {
				return err
			}
		case blazeProfileKind:
			documentEnvelope := documentBlazeEnvelope(reply)
			if documentEnvelope && !blazeDocumentNegotiated.Load() {
				return errors.New("BlazeCore document swap was not negotiated")
			}
			if reply.Payload != nil && reply.Payload.GetFields()["native_entries"] != nil && !blazeNativeNegotiated.Load() {
				return errors.New("BlazeCore native config was not negotiated")
			}
			if !blazeProfileNegotiated.Load() {
				return errors.New("BlazeCore profile was not negotiated")
			}
			driver, ok := drivers[blazeCoreID].(*blazeCoreDriver)
			if !ok {
				return errors.New("BlazeCore profile driver unavailable")
			}
			work, cancel := context.WithTimeout(ctx, 90*time.Second)
			receipt := driver.ApplyProfile(work, reply)
			cancel()
			if receipt == nil {
				return errors.New("invalid BlazeCore profile revision")
			}
			resultKind := blazeProfileResultKind
			if documentEnvelope && reply.Operation == "check" {
				resultKind = "blazecore_plan_result"
				receipt["operation_id"] = reply.Payload.GetFields()["operation_id"].GetStringValue()
			}
			result, err := newControlMessage(ident.UUID, resultKind, blazeCoreID, reply.Generation, receipt)
			if err != nil {
				return err
			}
			if err = send(result); err != nil {
				return err
			}
			if err := sendBlazeAccess(); err != nil {
				return err
			}
		case blazeSyncKind:
			if reply.Payload.GetFields()["inbound"] != nil && !blazeTaggedNegotiated.Load() {
				return errors.New("BlazeCore scoped access was not negotiated")
			}
			if !blazeAccessNegotiated.Load() {
				return errors.New("BlazeCore access was not negotiated")
			}
			driver, ok := drivers[blazeCoreID].(*blazeCoreDriver)
			if !ok {
				return errors.New("BlazeCore access was not negotiated")
			}
			work, cancel := context.WithTimeout(ctx, 15*time.Second)
			// A stale, invalid or interrupted sync is never acknowledged as
			// applied. Send a fresh snapshot so Panel can reconcile.
			if reply.Operation == "peers" {
				if !peersNegotiated.Load() || !blazeDocumentNegotiated.Load() {
					cancel()
					return errors.New("BlazeCore tunnel peers were not negotiated")
				}
				wire, err := peerParts.accept(reply, time.Now())
				if err == nil && wire == nil {
					cancel()
					continue
				}
				if err == nil && (len(wire.Peers) == 0 || peerUsageNegotiated.Load()) {
					_ = driver.reconcilePeers(work, reply.Generation, wire)
				}
			} else {
				_ = driver.ReconcileAccess(work, reply)
			}
			cancel()
			if err := sendBlazeAccess(); err != nil {
				return err
			}
		case "core_command":
			if !runtimeNegotiated.Load() {
				return errors.New("core commands not negotiated")
			}
			if action := commandResultOperation(reply.Operation); !powerEnabled && (action == "enable" || action == "disable") {
				return errors.New("core power not negotiated")
			}
			if reply.Operation == "latency" {
				if !latencyEnabled {
					return errors.New("outbound latency not negotiated")
				}
				startLatency(prepareCtx, probing, drivers, reply, send)
				continue
			}
			if reply.Operation == "prepare" {
				startPreparation(prepareCtx, preparing, drivers, reply, progressEnabled, send)
				continue
			}
			var target logTarget
			work := context.WithValue(ctx, logTargetKey{}, &target)
			work = withCoreProgress(work, progressEnabled && (reply.Operation == "install" || corePowerAction(reply.Operation)), reply, send)
			result, err := executeCoreCommand(work, drivers, reply)
			if err != nil {
				return err
			}
			if err = send(result); err != nil {
				return err
			}
			if reply.Operation == "logs" && result.Status == "ok" {
				logs.start(ctx, target, reply, send)
			}
			if reply.CoreID == blazeCoreID && result.Status == "ok" && reply.Operation != "logs" && reply.Operation != "disable" {
				if err = sendBlazeAccess(); err != nil {
					return err
				}
			}
		case "desired":
			if officialBlazeEnvelope(reply) && !blazeOfficialNegotiated {
				return errors.New("official BlazeCore image was not negotiated")
			}
			if reply.Generation == 0 {
				return errors.New("binary core generation required")
			}
			driver, ok := drivers[reply.CoreID]
			if !ok || driver == nil {
				return errors.New("binary command targeted unknown core")
			}
			workCtx, cancel := context.WithTimeout(ctx, 4*time.Minute)
			workCtx = withCoreProgress(workCtx, progressEnabled, reply, send)
			if reply.Operation == "stop" {
				coreProgress(workCtx, "stopping")
			}
			outcome, err := driver.ApplyDesired(workCtx, reply)
			cancel()
			if err != nil {
				return err
			}
			result, err := newControlMessage(ident.UUID, "result", reply.CoreID, reply.Generation, outcome.BlazeOfficial.payload())
			if err != nil {
				return err
			}
			result.Status = outcome.Status
			result.ErrorCode = outcome.ErrorCode
			if reply.CoreID == "xray/default" && reply.Operation == xraySubscriptionSync {
				result.Operation = xraySubscriptionSync
			}
			if err := send(result); err != nil {
				return err
			}
			if reply.CoreID == blazeCoreID && outcome.Status == "running" {
				if err := sendBlazeAccess(); err != nil {
					return err
				}
			}
		case "ping":
			pong, err := newControlMessage(ident.UUID, "pong", "", 0, nil)
			if err != nil {
				return err
			}
			if err := send(pong); err != nil {
				return err
			}
		default:
			return errors.New("unsupported panel binary control message")
		}
	}
}

// A single outbound binary WebSocket carries the entire Node management
// protocol. There is no transport switch, gRPC dial, or HTTP control fallback.
func runBinaryControl(ctx context.Context, origin string, ident identity, state, socket string) error {
	go observePublicAddresses(ctx)
	drivers := controlDrivers(state, socket)
	if blaze, ok := drivers[blazeCoreID].(*blazeCoreDriver); ok {
		go blaze.watchPeerLeases(ctx)
	}
	// Reconcile only an already durable local cutover, once per Node process
	// before data/control reports. No remote command or new install is needed.
	recovery := &xrayCoreDriver{stateDir: state, socket: socket}
	if newXrayReleaseStreamSupported(recovery) {
		runtime := xrayReleaseRuntime{dir: state, socket: socket}
		recovery.recoverInterruptedXrayRelease(ctx, runtime)
		if driver, ok := drivers["xray/default"].(*xrayCoreDriver); ok {
			go driver.watchLatencyProbes(ctx, runtime)
		}
	}
	for {
		if ctx.Err() != nil {
			return nil
		}
		stream, err := wsControlConnect(ctx, origin, ident)
		if err == nil {
			err = runControlStreamDrivers(ctx, stream, ident, state, drivers)
		}
		if ctx.Err() != nil {
			return nil
		}
		// Bounded reconnect after network failure; never downgrade to text.
		_ = err
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(5 * time.Second):
		}
	}
}
