package main

import (
	"context"
	"errors"
	"sync"
)

// coreDriver is the internal boundary between a Node control envelope and an
// independently managed child core. It is not another network service.
// Only completed/accepted drivers belong in the runtime dispatch map.
type coreDriver interface {
	ApplyDesired(context.Context, *controlEnvelope) (coreApplyResult, error)
}

type coreApplyResult struct {
	Status        string
	ErrorCode     string
	BlazeOfficial *blazeOfficialReceipt
}

// xrayCoreDriver preserves the original Xray generation semantics. A future
// AWG driver must own a distinct state directory and generation namespace.
type xrayCoreDriver struct {
	socket    string
	stateDir  string
	mu        sync.Mutex
	releaseMu sync.Mutex
}

func (d *xrayCoreDriver) ApplyDesired(ctx context.Context, envelope *controlEnvelope) (coreApplyResult, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	desired, err := controlDesiredFromPayload(envelope.Payload)
	if err != nil {
		if envelope.Operation == xraySubscriptionSync {
			return xraySyncError(xraySyncInvalid), nil
		}
		return coreApplyResult{}, err
	}
	if d.xrayReleaseMutationFenced() {
		return coreApplyResult{Status: "error", ErrorCode: "xray_release_recovery_required"}, nil
	}
	if envelope.Operation == xraySubscriptionSync || desired.Action == xraySubscriptionSync {
		if envelope.Operation != xraySubscriptionSync || desired.Action != xraySubscriptionSync ||
			uint64(desired.Generation) != envelope.Generation {
			return xraySyncError(xraySyncInvalid), nil
		}
		local, err := readXrayState(d.stateDir)
		if err != nil {
			return coreApplyResult{}, err
		}
		if !desired.matchesInstalledPin(local) {
			return coreApplyResult{Status: "error", ErrorCode: "xray_installed_pin_unconfirmed"}, nil
		}
		return d.applySubscriptionSync(ctx, local, desired)
	}
	if desired.ManagedInboundTags != nil {
		return coreApplyResult{}, errors.New("unexpected Xray subscription sync tags")
	}
	if uint64(desired.Generation) != envelope.Generation {
		return coreApplyResult{}, errors.New("desired generation mismatch")
	}
	local, err := readXrayState(d.stateDir)
	if err != nil {
		return coreApplyResult{}, err
	}
	if !desired.matchesInstalledPin(local) {
		return coreApplyResult{Status: "error", ErrorCode: "xray_installed_pin_unconfirmed"}, nil
	}
	if desired.Generation > local.Generation {
		next, applyErr := applyXrayDesired(ctx, d.socket, d.stateDir, local, desired)
		if applyErr != nil {
			next.Status = "error"
			if errors.Is(applyErr, errLiveRequiresRestart) {
				next.Status = "requires_restart"
			}
			next.Error = applyErr.Error()
			if len(next.Error) > 240 {
				next.Error = next.Error[:240]
			}
		}
		if err := saveXrayState(d.stateDir, next); err != nil {
			return coreApplyResult{}, err
		}
		local = next
	}
	result := coreApplyResult{Status: local.Status}
	if local.Error != "" {
		result.ErrorCode = "xray_apply_failed"
	}
	return result, nil
}

// Skip the read-only sample during replacement, keeping heartbeat independent
// and preventing queries against an address from a previous child epoch.
func (d *xrayCoreDriver) readTraffic(ctx context.Context) (map[string]any, error) {
	if !d.mu.TryLock() {
		return nil, nil
	}
	defer d.mu.Unlock()
	return readXrayTraffic(ctx, d.socket, d.stateDir)
}
