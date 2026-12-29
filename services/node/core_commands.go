package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"time"
)

const coreRuntimeCapability = "core.runtime.v1"
const corePowerCapability = "core.power.v2"

func corePowerAction(operation string) bool {
	return operation == "disable" || operation == "enable" || operation == "restart"
}

// A disabled core retains its owned container, image, mounts and generation.
func changeCorePower(ctx context.Context, run func(context.Context, time.Duration, ...string) (string, error), id, operation string, running bool) error {
	var args []string
	switch operation {
	case "disable":
		coreProgress(ctx, "stopping")
		if running {
			args = []string{"stop", "--timeout", "5", id}
		}
	case "enable":
		coreProgress(ctx, "starting")
		if !running {
			args = []string{"start", id}
		}
	case "restart":
		if !running {
			return errCoreCommand
		}
		coreProgress(ctx, "restarting")
		args = []string{"restart", "--timeout", "5", id}
	default:
		return errCoreCommand
	}
	if len(args) > 0 {
		if _, err := run(ctx, 25*time.Second, args...); err != nil {
			return err
		}
	}
	coreProgress(ctx, "checking_state")
	return nil
}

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
	if corePowerAction(msg.Operation) {
		coreProgress(ctx, "checking")
	}
	if msg.Operation == "latency" {
		err = measureOutbounds(work, drivers[msg.CoreID], msg.Generation, request.Request, payload)
	} else if msg.Operation == "prepare" {
		work = context.WithValue(work, preflightOperationKey{}, request.OperationID)
		err = prepareCore(work, drivers[msg.CoreID], request.Request, payload)
	} else {
		switch d := drivers[msg.CoreID].(type) {
		case *blazeCoreDriver:
			err = d.runCoreCommand(work, msg, request, payload)
		case *xrayCoreDriver:
			err = d.runCoreCommand(work, msg, request, payload)
		default:
			return nil, errCoreCommand
		}
	}
	reply, buildErr := newControlMessage(msg.NodeUUID, "core_command_result", msg.CoreID, msg.Generation, payload)
	if buildErr != nil {
		return nil, buildErr
	}
	reply.Operation = commandResultOperation(msg.Operation)
	reply.Status = powerResultStatus(msg.Operation, err)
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
	action := commandResultOperation(msg.Operation)
	if !corePowerAction(action) || decodeCommand(req.Request, &guard) != nil {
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
	if msg.Operation == "enable" && child.running {
		return errPowerUnconfirmed
	}
	if err = applyPower(ctx, r.run, d.stateDir, child.id, child.running, msg, req.OperationID); err != nil {
		return err
	}
	after, err := r.ownedChild(ctx)
	if err != nil || after == nil || after.id != child.id || after.running != (action != "disable") {
		if action == "disable" {
			return errPowerUnconfirmed
		}
		return failedEnable(ctx, r.run, child.id, msg.Operation, errCoreCommand)
	}
	if !after.running {
		return nil
	}
	// The next access report carries the new epoch. Profile replay verifies
	// the persisted document before the panel renews any inbound leases.
	err = r.waitBlazeReady(ctx, generation, state.Image)
	return failedEnable(ctx, r.run, child.id, msg.Operation, err)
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
	if msg.Operation == "reset" && generation == local.Generation && local.Status == "stopped" && child == nil {
		return nil
	}
	if msg.Operation == "reset" && generation > local.Generation {
		if child != nil {
			if _, err = r.docker(ctx, 20*time.Second, "rm", "-f", child.ID); err != nil {
				return err
			}
		}
		return saveXrayState(d.stateDir, xrayLocalState{Generation: generation, Status: "stopped"})
	}
	if msg.Operation == "observe_install" {
		return observeInstalledXray(ctx, r, local, child, generation, req, result)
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
	image, err := local.imageForVersion(local.ImageVersion)
	if err != nil || child.Reference != image {
		return errCoreCommand
	}
	if msg.Operation == "enable" {
		if child.Running {
			return errPowerUnconfirmed
		}
		if d.prepareXrayEnable(ctx, local, req.Request) != nil {
			return errCoreCommand
		}
	}
	if err = applyPower(ctx, r.docker, d.stateDir, child.ID, child.Running, msg, req.OperationID); err != nil {
		return err
	}
	if commandResultOperation(msg.Operation) == "disable" {
		after, err := r.inspect(ctx, xrayChildName)
		if err != nil || after == nil || after.ID != child.ID || after.Running {
			return errPowerUnconfirmed
		}
		return nil
	}
	if msg.Operation == "observe_enable" {
		child.StartedAt = ""
	}
	err = r.waitRestarted(ctx, child)
	return failedEnable(ctx, r.docker, child.ID, msg.Operation, err)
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
	if checked := d.prepared.take(artifact.Image, artifact.Version); checked != nil {
		ctx = context.WithValue(ctx, xrayBootstrapKey{}, checked)
	}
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

// A lost receipt may be recovered on reconnect, but must never trigger a second install.
func observeInstalledXray(ctx context.Context, r xrayReleaseRuntime, local xrayLocalState, child *xrayReleaseChild, generation int, req coreCommand, result map[string]any) error {
	var artifact struct {
		Image   string `json:"image"`
		Version string `json:"version"`
	}
	if decodeCommand(req.Request, &artifact) != nil || !xrayReleaseImageRE.MatchString(artifact.Image) || !validXrayReleaseVersion(artifact.Version) {
		return errCoreCommand
	}
	if child == nil || !child.Running || child.Reference != artifact.Image || local.Generation != generation || local.Status != "running" || local.ImageVersion != artifact.Version || local.ImagePin != artifact.Image {
		return errCoreCommand
	}
	output, err := r.docker(ctx, 8*time.Second, "exec", child.ID, xrayReleaseBin, "version")
	if err != nil || xrayReleaseNativeVersion(output) != artifact.Version {
		return errCoreCommand
	}
	result["version"], result["image"] = artifact.Version, artifact.Image
	return nil
}
