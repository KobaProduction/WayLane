package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"
)

var errPowerUnconfirmed = errors.New("core power requires observation")
var errPowerUnchanged = errors.New("core power did not change")

func powerResultStatus(operation string, err error) string {
	if err == nil {
		return "ok"
	}
	observing := operation == "observe_enable" || operation == "observe_disable"
	if errors.Is(err, errPowerUnconfirmed) || (observing && !errors.Is(err, errPowerUnchanged)) {
		return "unconfirmed"
	}
	return "error"
}

// A failed start or readiness check does not imply the listener is closed.
// Compensate only the original enable on its exact container, never a probe.
func failedEnable(ctx context.Context, run func(context.Context, time.Duration, ...string) (string, error),
	child, operation string, failure error) error {
	if failure == nil || commandResultOperation(operation) != "enable" {
		return failure
	}
	if operation == "observe_enable" {
		return errPowerUnconfirmed
	}
	cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 35*time.Second)
	defer cancel()
	if _, err := run(cleanup, 25*time.Second, "stop", "--timeout", "5", child); err != nil {
		return errPowerUnconfirmed
	}
	state, err := run(cleanup, 5*time.Second, "inspect", "--format", "{{.State.Status}}", child)
	if err != nil || (state != "exited" && state != "created") {
		return errPowerUnconfirmed
	}
	return failure
}

func commandResultOperation(operation string) string {
	switch operation {
	case "observe_install":
		return "install"
	case "observe_disable":
		return "disable"
	case "observe_enable":
		return "enable"
	}
	return operation
}

// Each engine retains just the last attempted change. A receipt lost after
// Docker mutated the child can be recovered without replaying the mutation.
type powerAttempt struct {
	OperationID string `json:"operation_id"`
	Action      string `json:"action"`
	Generation  uint64 `json:"generation"`
	Child       string `json:"child"`
}

func applyPower(ctx context.Context, run func(context.Context, time.Duration, ...string) (string, error),
	dir, child string, running bool, msg *controlEnvelope, operationID string) error {
	action := commandResultOperation(msg.Operation)
	if action == "restart" {
		return changeCorePower(ctx, run, child, action, running)
	}
	if action != "enable" && action != "disable" {
		return errCoreCommand
	}
	path, err := powerAttemptPath(dir, msg.CoreID)
	if err != nil {
		return err
	}
	attempt := powerAttempt{operationID, action, msg.Generation, child}
	if msg.Operation != action {
		if running != (action == "enable") {
			return errPowerUnchanged
		}
		data, err := os.ReadFile(path)
		var saved powerAttempt
		if err != nil || decodeCommand(data, &saved) != nil || saved != attempt {
			return errCoreCommand
		}
		return nil
	}
	raw, err := json.Marshal(attempt)
	if err != nil || writePrivateFile(path, raw) != nil {
		return errCoreCommand
	}
	err = changeCorePower(ctx, run, child, action, running)
	if action == "disable" && err != nil {
		return errPowerUnconfirmed
	}
	return failedEnable(ctx, run, child, msg.Operation, err)
}

func powerAttemptPath(dir, id string) (string, error) {
	switch id {
	case "xray/default":
		return privateXrayFile(dir, "power.json")
	case blazeCoreID:
		base, err := blazePrivateDir(dir)
		return filepath.Join(base, "power.json"), err
	default:
		return "", errCoreCommand
	}
}

// Refresh the stopped child's bind source before Docker can reopen a listener.
// Only managed subscribers and renewed private TLS pairs may change. The release, configuration
// and generation still have to match the installed baseline.
func (d *xrayCoreDriver) prepareXrayEnable(ctx context.Context, local xrayLocalState, raw json.RawMessage) error {
	var desired xrayDesired
	if decodeCommand(raw, &desired) != nil || !desired.Configured || desired.Action != "enable" ||
		desired.Generation != local.Generation || desired.AppliedGeneration != local.Generation ||
		desired.ImageVersion != local.ImageVersion || !desired.matchesInstalledPin(local) {
		return errCoreCommand
	}
	secured, err := privateXrayConfig(d.stateDir, desired.Config, installXrayTLS)
	if err != nil {
		return errCoreCommand
	}
	desired.Config = secured
	if len(desired.ManagedInboundTags) == 0 && sameJSON(local.Config, desired.Config) {
		return nil
	}
	if len(desired.ManagedInboundTags) > 0 && !validXraySyncTags(desired.ManagedInboundTags) {
		return errCoreCommand
	}
	path, err := privateXrayFile(d.stateDir, "config.json")
	if err != nil {
		return err
	}
	candidate, err := xrayEnableCandidate(path, local.Config, desired)
	if err != nil {
		return err
	}
	image, err := local.imageForVersion(local.ImageVersion)
	if err != nil {
		return err
	}
	desired.Action = "reconfigure" // Local validation only, never pull an image.
	if err = checkXrayCandidate(ctx, d.socket, d.stateDir, image, desired, candidate); err != nil {
		return err
	}
	if err = writePrivateFile(path, candidate); err != nil {
		return err
	}
	local.Config = desired.Config
	return saveXrayState(d.stateDir, local)
}

// Only ignore the material digest of a private certificate file. Slot count,
// inbound tag, custom paths and all other settings remain part of the fence.
func xrayEnableBaseline(raw json.RawMessage) (json.RawMessage, error) {
	return mapXrayCertificates(raw, func(_ string, pair map[string]any) error {
		for _, field := range []string{"certificateFile", "keyFile"} {
			path, _ := pair[field].(string)
			relative, ok := strings.CutPrefix(path, xrayReleaseBind+"/")
			if ok && xrayReleaseTLSPathRE.MatchString(relative) {
				pair[field] = []string{filepath.Base(path)}
			}
		}
		return nil
	})
}

func xrayEnableCandidate(path string, previous json.RawMessage, desired xrayDesired) (json.RawMessage, error) {
	active, err := os.ReadFile(path)
	previous = installedXrayTLS(previous, active)
	_, matchErr := installedXrayPolicy(active, previous, xrayControlSocket)
	if err != nil || matchErr != nil {
		return nil, errCoreCommand
	}
	before, err := xrayEnableBaseline(previous)
	after, nextErr := xrayEnableBaseline(desired.Config)
	if err != nil || nextErr != nil {
		return nil, errCoreCommand
	}
	if _, err := xraySyncManagedDeltas(before, after, desired.ManagedInboundTags); err != nil {
		return nil, err
	}
	return injectXrayControlAPI(desired.Config, xrayControlSocket)
}
