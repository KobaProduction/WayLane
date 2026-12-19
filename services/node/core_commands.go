package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"time"
)

const coreRuntimeCapability = "core.runtime.v1"
const xrayBootstrap = `{"inbounds":[],"outbounds":[{"protocol":"blackhole","tag":"block"}]}`

var errCoreCommand = errors.New("core command unconfirmed")

type coreCommand struct {
	OperationID string          `json:"operation_id"`
	Request     json.RawMessage `json:"request"`
}

func decodeCommand(raw []byte, target any) error {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	return dec.Decode(target)
}

func executeCoreCommand(ctx context.Context, drivers map[string]coreDriver, msg *controlEnvelope) (*controlEnvelope, error) {
	var request coreCommand
	if msg.Payload == nil || msg.Generation < 1 || msg.Generation > blazeMaxGeneration {
		return nil, errCoreCommand
	}
	raw, err := json.Marshal(normalizeControlNumbers(msg.Payload.AsMap()))
	if err != nil || decodeCommand(raw, &request) != nil || !blazeUUID.MatchString(request.OperationID) {
		return nil, errCoreCommand
	}
	payload := map[string]any{"operation_id": request.OperationID}
	work, cancel := context.WithTimeout(ctx, 4*time.Minute)
	defer cancel()
	switch d := drivers[msg.CoreID].(type) {
	case *blazeCoreDriver:
		err = d.runCoreCommand(work, msg, request, payload)
	case *xrayCoreDriver:
		err = d.runCoreCommand(work, msg, request, payload)
	default:
		return nil, errCoreCommand
	}
	reply, buildErr := newControlMessage(msg.NodeUUID, "core_command_result", msg.CoreID, msg.Generation, payload)
	if buildErr != nil {
		return nil, buildErr
	}
	reply.Operation = msg.Operation
	reply.Status = "ok"
	if err != nil {
		reply.Status = "error"
	}
	return reply, nil
}

func (d *blazeCoreDriver) runCoreCommand(ctx context.Context, msg *controlEnvelope, req coreCommand, result map[string]any) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	state, err := readBlazeState(d.stateDir)
	r, ok := d.engine.(*blazeChildRuntime)
	if !ok || err != nil || d.fencedArchiveLifecycle() {
		return errCoreCommand
	}
	generation := int(msg.Generation)
	if state.AppliedGeneration != generation || state.LastGeneration != generation || state.Status != "running" {
		return errCoreCommand
	}
	child, err := r.ownedChild(ctx)
	if err != nil || child == nil || child.generation != generation || child.image != state.Image {
		return errCoreCommand
	}
	if msg.Operation == "logs" {
		return coreContainerLogs(ctx, child.id, result)
	}
	var guard struct {
		Revision int `json:"revision"`
	}
	if msg.Operation != "restart" || decodeCommand(req.Request, &guard) != nil {
		return errCoreCommand
	}
	base, err := r.generationDir(generation)
	if err != nil {
		return err
	}
	journal, err := readBlazeProfileJournal(base)
	if err != nil || journal.Revision != guard.Revision || (journal.Revision > 0 && journal.Status != "applied") {
		return errCoreCommand
	}
	if _, err = r.run(ctx, 25*time.Second, "restart", "--timeout", "5", child.id); err != nil {
		return err
	}
	// The next access report carries the new epoch. Profile replay verifies
	// the persisted document before the panel renews any inbound leases.
	return r.waitBlazeReady(ctx, generation, state.Image)
}

func (d *xrayCoreDriver) runCoreCommand(ctx context.Context, msg *controlEnvelope, req coreCommand, result map[string]any) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	local, err := readXrayState(d.stateDir)
	if err != nil || d.xrayReleaseMutationFenced() {
		return errCoreCommand
	}
	r := xrayReleaseRuntime{dir: d.stateDir, socket: d.socket}
	generation := int(msg.Generation)
	child, err := r.inspect(ctx, xrayChildName)
	if err != nil {
		return err
	}
	if msg.Operation == "reset" && generation > local.Generation {
		if child != nil {
			if _, err = r.docker(ctx, 20*time.Second, "rm", "-f", child.ID); err != nil {
				return err
			}
		}
		return saveXrayState(d.stateDir, xrayLocalState{Generation: generation, Status: "stopped"})
	}
	if msg.Operation == "install" {
		if generation <= local.Generation || (local.Status != "" && local.Status != "stopped") || (child != nil && child.Running) {
			return errCoreCommand
		}
		return d.installXray(ctx, r, generation, req, result)
	}
	if local.Generation != generation || local.Status != "running" || child == nil {
		return errCoreCommand
	}
	if msg.Operation == "logs" {
		return coreContainerLogs(ctx, child.ID, result)
	}
	if msg.Operation != "restart" {
		return errCoreCommand
	}
	if _, err = r.docker(ctx, 25*time.Second, "restart", "--timeout", "5", child.ID); err != nil {
		return err
	}
	return r.waitRestarted(ctx, child)
}

func (r xrayReleaseRuntime) waitRestarted(ctx context.Context, before *xrayReleaseChild) error {
	for i := 0; i < 15; i++ {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(300 * time.Millisecond):
		}
		child, err := r.inspect(ctx, xrayChildName)
		if err != nil || child == nil || child.ID != before.ID {
			return errCoreCommand
		}
		if child.Running && child.StartedAt != before.StartedAt {
			if _, err = r.docker(ctx, 5*time.Second, "exec", child.ID, xrayReleaseBin, "api", "statsquery", "-s", xrayControlTarget(xrayControlSocket), "-pattern", "user>>>", "-reset=false"); err == nil {
				return nil
			}
		}
	}
	return errCoreCommand
}

func (d *xrayCoreDriver) installXray(ctx context.Context, r xrayReleaseRuntime, generation int, req coreCommand, result map[string]any) error {
	var artifact struct {
		Image   string `json:"image"`
		Version string `json:"version"`
	}
	if decodeCommand(req.Request, &artifact) != nil || !xrayReleaseImageRE.MatchString(artifact.Image) || !validXrayReleaseVersion(artifact.Version) {
		return errCoreCommand
	}
	desired := xrayDesired{Action: "deploy", Generation: generation, ImageVersion: artifact.Version, ImagePin: artifact.Image, Config: json.RawMessage(xrayBootstrap)}
	state := xrayLocalState{ImagePin: artifact.Image, ImageVersion: artifact.Version}
	next, err := applyXrayDesired(ctx, d.socket, d.stateDir, state, desired)
	if err != nil {
		return err
	}
	output, err := r.docker(ctx, 8*time.Second, "exec", xrayChildName, xrayReleaseBin, "version")
	if err != nil || xrayReleaseNativeVersion(output) != artifact.Version {
		return errCoreCommand
	}
	if err = saveXrayState(d.stateDir, next); err != nil {
		return err
	}
	result["image"] = artifact.Image
	result["version"] = artifact.Version
	return nil
}
