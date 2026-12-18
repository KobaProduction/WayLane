package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"
)

const blazeOfficialImageCapability = "blazecore.official-image.v1"

var blazeOfficialImageRE = regexp.MustCompile(`^ghcr[.]io/kobaproduction/blazecore@sha256:[0-9a-f]{64}$`)
var blazeOfficialVersionRE = regexp.MustCompile(`^(0|[1-9][0-9]*)[.][1-9][0-9]*$`)

type blazeOfficialEngine interface {
	StartOfficial(context.Context, int, string, string) (string, error)
	ConfirmOfficial(context.Context, int, string, string) (string, error)
}

type blazeOfficialReceipt struct {
	Image   string
	Version string
}

func (r *blazeOfficialReceipt) payload() map[string]any {
	if r == nil {
		return nil
	}
	return map[string]any{"image": r.Image, "version": r.Version}
}

func validBlazeOfficialVersion(version string) bool {
	return len(version) <= 32 && blazeOfficialVersionRE.MatchString(version)
}

func (d blazeDesired) officialImage() bool { return blazeOfficialImageRE.MatchString(d.Image) }

func (d blazeDesired) validRelease() bool {
	if d.officialImage() {
		return validBlazeOfficialVersion(d.Version) && validBlazeConfigForImage(d.Config, d.Image)
	}
	return d.Version == "" && blazeImageRE.MatchString(d.Image) && validBlazeConfigForImage(d.Config, d.Image)
}

func (s blazeState) validRelease() bool {
	if s.Status == "running" && (s.AppliedGeneration == 0 || !blazeManagedImage(s.Image)) {
		return false
	}
	if blazeOfficialImageRE.MatchString(s.Image) || s.Image == blazeArchiveLauncher {
		return validBlazeOfficialVersion(s.Version) && s.AppliedGeneration > 0 && s.Status != "stopped"
	}
	return s.Version == ""
}

func blazeImageVersionMatches(image, output, expected string) bool {
	if blazeOfficialImageRE.MatchString(image) {
		return validBlazeOfficialVersion(expected) && output == "BlazeCore "+expected
	}
	return expected == "" && blazeVersionMatches(image, strings.SplitN(output, "\n", 2)[0])
}

func blazeBootstrapConfig(image, secret string) ([]byte, error) {
	if blazeOfficialImageRE.MatchString(image) || image == blazeArchiveLauncher {
		return blazeManagedDocumentConfig(blazeContainerSocketDir, secret)
	}
	return blazeManagedConfig(blazeContainerSocketDir, secret)
}

func (r *blazeChildRuntime) StartOfficial(ctx context.Context, generation int, image, expected string) (string, error) {
	if !blazeOfficialImageRE.MatchString(image) || !validBlazeOfficialVersion(expected) {
		return "", errors.New("official BlazeCore digest and version required")
	}
	if err := r.startBlaze(ctx, generation, image, expected); err != nil {
		return "", err
	}
	observed, err := r.ConfirmOfficial(ctx, generation, image, expected)
	if err != nil {
		r.removeFailedBlazeLaunch(generation, image)
	}
	return observed, err
}

func (r *blazeChildRuntime) ConfirmOfficial(ctx context.Context, generation int, image, expected string) (string, error) {
	child, err := r.ownedChild(ctx)
	if err != nil || child == nil || !child.running || child.generation != generation || child.image != image {
		return "", errors.New("official BlazeCore owned generation is not running")
	}
	if err = r.Healthy(ctx, generation, image); err != nil {
		return "", err
	}
	out, err := r.run(ctx, 8*time.Second, "exec", child.id, blazeExecutable, "-V")
	if err != nil || !blazeImageVersionMatches(image, out, expected) {
		return "", errors.New("official BlazeCore running version mismatch")
	}
	return strings.TrimPrefix(out, "BlazeCore "), nil
}

func blazeCheckOfficialManagement(ctx context.Context, base string) error {
	m, err := blazeManagementForGeneration(base)
	if err != nil {
		return err
	}
	if err = m.checkRuntimeAndAccess(ctx); err != nil {
		return err
	}
	var raw json.RawMessage
	if err = m.request(ctx, http.MethodGet, "/v1/runtime/capabilities", nil, &raw); err != nil {
		return err
	}
	var caps struct {
		Replace  bool `json:"replace"`
		Preview  bool `json:"preview"`
		Validate bool `json:"validate"`
		MaxBytes int  `json:"max_config_request_bytes"`
	}
	if json.Unmarshal(raw, &caps) != nil || !caps.Replace || !caps.Preview || !caps.Validate || caps.MaxBytes < 1 {
		return errors.New("official BlazeCore document management unavailable")
	}
	return nil
}

func (d *blazeCoreDriver) replayBlazeDesired(ctx context.Context, state blazeState) (coreApplyResult, error) {
	if state.ResultStatus == "running" {
		if state.Version != "" {
			return d.confirmOfficialResult(ctx, state), nil
		}
		if d.engine.Healthy(ctx, state.AppliedGeneration, state.Image) != nil {
			return blazeResult("blazecore_unhealthy"), nil
		}
	}
	if state.ResultStatus == "stopped" && d.engine.Stopped(ctx) != nil {
		return blazeResult("blazecore_unhealthy"), nil
	}
	return coreApplyResult{Status: state.ResultStatus, ErrorCode: state.ErrorCode}, nil
}

func (d *blazeCoreDriver) confirmOfficialResult(ctx context.Context, state blazeState) coreApplyResult {
	engine, ok := d.engine.(blazeOfficialEngine)
	if !ok {
		return blazeResult("blazecore_official_unavailable")
	}
	version, err := engine.ConfirmOfficial(ctx, state.AppliedGeneration, state.Image, state.Version)
	if err != nil || version != state.Version {
		return blazeResult("blazecore_unhealthy")
	}
	return officialBlazeRunningResult(state.Image, version)
}

func (d *blazeCoreDriver) applyOfficialDeploy(ctx context.Context, desired blazeDesired, state blazeState, hash string) (coreApplyResult, error) {
	engine, ok := d.engine.(blazeOfficialEngine)
	if !ok {
		return blazeResult("blazecore_official_unavailable"), nil
	}
	// The existing lifecycle allows explicit stopped-only deploy, not binary
	// replacement. Reject without advancing or invalidating the active child.
	if (state.Status != "" && state.Status != "stopped") || d.engine.Stopped(ctx) != nil {
		return blazeResult("blazecore_stop_required"), nil
	}
	state.LastGeneration, state.RequestHash = desired.Generation, hash
	state.ResultStatus, state.Status, state.ErrorCode = "pending", "unknown", ""
	if saveBlazeState(d.stateDir, state) != nil {
		return blazeResult("blazecore_state_unavailable"), nil
	}
	return d.finishOfficialDeploy(ctx, desired, state, engine), nil
}

func (d *blazeCoreDriver) finishOfficialDeploy(ctx context.Context, desired blazeDesired, state blazeState, engine blazeOfficialEngine) coreApplyResult {
	version, err := engine.StartOfficial(ctx, desired.Generation, desired.Image, desired.Version)
	if err != nil || version != desired.Version {
		return d.failOfficialDeploy(ctx, state)
	}
	state.AppliedGeneration = desired.Generation
	state.Image, state.Version = desired.Image, version
	state.Status, state.ResultStatus = "running", "running"
	if saveBlazeState(d.stateDir, state) != nil {
		return blazeResult("blazecore_state_unavailable")
	}
	return officialBlazeRunningResult(state.Image, version)
}

func officialBlazeRunningResult(image, version string) coreApplyResult {
	return coreApplyResult{Status: "running", BlazeOfficial: &blazeOfficialReceipt{Image: image, Version: version}}
}

func (d *blazeCoreDriver) failOfficialDeploy(ctx context.Context, state blazeState) coreApplyResult {
	if d.engine.Stopped(ctx) == nil {
		state.Status = "stopped"
	}
	state.ResultStatus, state.ErrorCode = "error", "blazecore_apply_failed"
	if saveBlazeState(d.stateDir, state) != nil {
		return blazeResult("blazecore_state_unavailable")
	}
	return blazeResult(state.ErrorCode)
}

func officialBlazeEnvelope(reply *controlEnvelope) bool {
	fields := reply.Payload.GetFields()
	return reply.CoreID == blazeCoreID &&
		(blazeOfficialImageRE.MatchString(fields["image"].GetStringValue()) || fields["version"] != nil)
}

func officialBlazeDriverSupported(drivers map[string]coreDriver) bool {
	if !blazeDriverSupported() {
		return false
	}
	driver, ok := drivers[blazeCoreID].(*blazeCoreDriver)
	if !ok || driver == nil {
		return false
	}
	_, supported := driver.engine.(blazeOfficialEngine)
	return supported
}
