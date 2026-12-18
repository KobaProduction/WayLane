package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"runtime"
	"slices"
	"strings"
	"time"
)

const xraySubscriptionSync = "sync_users"
const xraySubscriptionSyncCapability = "xray.managed-subscription-sync.v1"

const xraySyncInvalid = "xray_sync_invalid"
const xraySyncStale = "xray_sync_stale"
const xraySyncNotLive = "xray_sync_not_live"
const xraySyncUnconfirmed = "xray_sync_unconfirmed"
const xraySyncFailed = "xray_sync_failed"

func xraySubscriptionSyncSupported() bool { return runtime.GOOS == "linux" }

func xraySyncError(code string) coreApplyResult {
	if code == xraySyncNotLive {
		return coreApplyResult{Status: "requires_restart", ErrorCode: code}
	}
	return coreApplyResult{Status: "error", ErrorCode: code}
}

func validXraySyncTags(tags []string) bool {
	if len(tags) == 0 || len(tags) > 16 || !slices.IsSorted(tags) {
		return false
	}
	for i, tag := range tags {
		if tag == "" || len(tag) > 128 || tag == xrayControlTag || (i > 0 && tags[i-1] == tag) {
			return false
		}
	}
	return true
}

func xraySyncFingerprint(desired xrayDesired) (string, error) {
	raw, err := json.Marshal(desired)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:]), nil
}

// An identical replay returns only its durable outcome. A superseded or changed
// request never borrows the status of an unrelated local generation.
func xraySyncReplay(old xrayLocalState, desired xrayDesired, digest string) (coreApplyResult, bool) {
	if desired.Generation > old.Generation && desired.AppliedGeneration == old.Generation {
		return coreApplyResult{}, false
	}
	if old.Generation != desired.Generation || old.SyncFingerprint != digest {
		return xraySyncError(xraySyncStale), true
	}
	if old.Status == "running" {
		return coreApplyResult{Status: "running"}, true
	}
	return xraySyncError(old.Error), true
}

func (d *xrayCoreDriver) applySubscriptionSync(ctx context.Context, old xrayLocalState, desired xrayDesired) (coreApplyResult, error) {
	if !xraySubscriptionSyncSupported() || !validXraySyncTags(desired.ManagedInboundTags) ||
		desired.AppliedGeneration < 1 || desired.Generation != desired.AppliedGeneration+1 {
		return xraySyncError(xraySyncInvalid), nil
	}
	digest, err := xraySyncFingerprint(desired)
	if err != nil {
		return xraySyncError(xraySyncInvalid), nil
	}
	if result, done := xraySyncReplay(old, desired, digest); done {
		return result, nil
	}
	return d.recordSubscriptionSync(ctx, old, desired, digest)
}

func (d *xrayCoreDriver) recordSubscriptionSync(ctx context.Context, old xrayLocalState, desired xrayDesired, digest string) (coreApplyResult, error) {
	next := old
	next.Generation, next.SyncFingerprint = desired.Generation, digest
	next.Status, next.Error = "error", xraySyncUnconfirmed
	persistBarrier := func() error { return saveXrayState(d.stateDir, next) }
	err := d.runSubscriptionSync(ctx, old, desired, persistBarrier)
	outcome := coreApplyResult{Status: "running"}
	if errors.Is(err, errLiveRequiresRestart) {
		outcome = xraySyncError(xraySyncNotLive)
	} else if err != nil {
		outcome = xraySyncError(xraySyncFailed)
	} else {
		next.Config = desired.Config
	}
	next.Status, next.Error = outcome.Status, outcome.ErrorCode
	return outcome, saveXrayState(d.stateDir, next)
}

type xraySyncDelta struct {
	before, after       json.RawMessage
	removals, additions []json.RawMessage
	tag                 string
}

func xraySyncUserIdentity(raw json.RawMessage) bool {
	var account struct {
		Email string `json:"email"`
	}
	return json.Unmarshal(raw, &account) == nil && subscriptionStatsUUID.MatchString(account.Email)
}

func xraySyncManagedInbound(before, after json.RawMessage, tag string) (xraySyncDelta, error) {
	protocol, oldUsers, newUsers, ok := usersOnlyDelta(before, after)
	if !ok || (protocol != "vless" && protocol != "vmess" && protocol != "trojan") {
		return xraySyncDelta{}, errLiveRequiresRestart
	}
	for _, users := range [][]json.RawMessage{oldUsers, newUsers} {
		for _, user := range users {
			if !xraySyncUserIdentity(user) {
				return xraySyncDelta{}, errLiveRequiresRestart
			}
		}
	}
	return xraySyncDelta{before: before, after: after, removals: oldUsers, additions: newUsers, tag: tag}, nil
}

func withoutXrayInbounds(raw json.RawMessage) (map[string]json.RawMessage, []json.RawMessage, error) {
	var document map[string]json.RawMessage
	if json.Unmarshal(raw, &document) != nil {
		return nil, nil, errLiveRequiresRestart
	}
	var inbounds []json.RawMessage
	if json.Unmarshal(document["inbounds"], &inbounds) != nil || len(inbounds) == 0 {
		return nil, nil, errLiveRequiresRestart
	}
	delete(document, "inbounds")
	return document, inbounds, nil
}

func xraySyncOtherFieldsUnchanged(before, after map[string]json.RawMessage) bool {
	if len(before) != len(after) {
		return false
	}
	for field, original := range before {
		if !sameJSON(original, after[field]) {
			return false
		}
	}
	return true
}

func xraySyncManagedDeltas(before, after json.RawMessage, tags []string) ([]xraySyncDelta, error) {
	oldFields, earlier, err := withoutXrayInbounds(before)
	newFields, newer, nextErr := withoutXrayInbounds(after)
	if err != nil || nextErr != nil || !xraySyncOtherFieldsUnchanged(oldFields, newFields) {
		return nil, errLiveRequiresRestart
	}
	return xraySyncInboundDeltas(earlier, newer, tags)
}

func xraySyncInboundDeltas(earlier, newer []json.RawMessage, tags []string) ([]xraySyncDelta, error) {
	if len(earlier) != len(newer) {
		return nil, errLiveRequiresRestart
	}
	seen, deltas := make(map[string]bool), make([]xraySyncDelta, 0, len(tags))
	for i, original := range earlier {
		delta, err := xraySyncInboundDelta(original, newer[i], tags, seen)
		if err != nil {
			return nil, err
		}
		if delta.tag != "" {
			deltas = append(deltas, delta)
		}
	}
	for _, tag := range tags {
		if !seen[tag] {
			return nil, errLiveRequiresRestart
		}
	}
	return deltas, nil
}

func xraySyncInboundDelta(before, after json.RawMessage, allowed []string, seen map[string]bool) (xraySyncDelta, error) {
	var inbound struct {
		Tag string `json:"tag"`
	}
	if json.Unmarshal(before, &inbound) != nil || inbound.Tag == "" || seen[inbound.Tag] {
		return xraySyncDelta{}, errLiveRequiresRestart
	}
	seen[inbound.Tag] = true
	if slices.Contains(allowed, inbound.Tag) {
		return xraySyncManagedInbound(before, after, inbound.Tag)
	}
	if !sameJSON(before, after) {
		return xraySyncDelta{}, errLiveRequiresRestart
	}
	return xraySyncDelta{}, nil
}

func verifyExistingXrayTLS(path string, expected []byte) error {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() != int64(len(expected)) {
		return errLiveRequiresRestart
	}
	actual, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(actual, expected) {
		return errLiveRequiresRestart
	}
	return nil
}

func (d *xrayCoreDriver) syncRuntimeCandidate(configPath string, old xrayLocalState, desired xrayDesired) (json.RawMessage, []xraySyncDelta, string, error) {
	active, err := os.ReadFile(configPath)
	address, addrErr := runtimeXrayControlAddress(d.stateDir)
	if err != nil || addrErr != nil || address != xrayControlSocket {
		return nil, nil, "", errLiveRequiresRestart
	}
	previous, next, err := d.syncMaterializedPair(address, old, desired)
	if err != nil || !sameJSON(active, previous) {
		return nil, nil, "", errLiveRequiresRestart
	}
	deltas, err := xraySyncManagedDeltas(active, next, desired.ManagedInboundTags)
	return next, deltas, xrayControlTarget(address), err
}

func (d *xrayCoreDriver) syncMaterializedPair(address string, old xrayLocalState, desired xrayDesired) (json.RawMessage, json.RawMessage, error) {
	if old.Status != "running" || old.ImageVersion != desired.ImageVersion || validXrayConfig(desired.Config) != nil {
		return nil, nil, errLiveRequiresRestart
	}
	if _, err := xraySyncManagedDeltas(old.Config, desired.Config, desired.ManagedInboundTags); err != nil {
		return nil, nil, err
	}
	before, err := mapXrayTLS(d.stateDir, old.Generation, old.Config, desired.TLSCertificates, address, verifyExistingXrayTLS)
	if err != nil {
		return nil, nil, err
	}
	after, err := mapXrayTLS(d.stateDir, desired.Generation, desired.Config, desired.TLSCertificates, address, verifyExistingXrayTLS)
	return before, after, err
}

func (d *xrayCoreDriver) runSubscriptionSync(ctx context.Context, old xrayLocalState, desired xrayDesired, barrier func() error) error {
	configPath, err := privateXrayFile(d.stateDir, "config.json")
	if err != nil {
		return err
	}
	candidate, deltas, target, err := d.syncRuntimeCandidate(configPath, old, desired)
	if err != nil {
		return err
	}
	if err = d.verifyXraySyncRuntime(ctx, old, desired, target); err != nil {
		return err
	}
	stager := newXrayLiveStager(d.stateDir, desired.Generation)
	return runXrayLiveChange(ctx, func() ([]xrayLiveStep, error) {
		steps, err := stageXraySyncDeltas(target, stager, deltas)
		if err == nil {
			err = barrier() // Durable before issuing any mutating RPC.
		}
		return steps, err
	}, d.runXraySyncUser, func() error { return writePrivateFile(configPath, candidate) })
}

func stageXraySyncDeltas(target string, stage func(string, json.RawMessage) (string, error), deltas []xraySyncDelta) ([]xrayLiveStep, error) {
	plan := xrayLivePlan{target: target, stage: stage}
	for _, delta := range deltas {
		if err := plan.users(delta.tag, delta.before, delta.removals, true); err != nil {
			return nil, err
		}
		if err := plan.users(delta.tag, delta.after, delta.additions, false); err != nil {
			return nil, err
		}
	}
	return plan.steps, nil
}

func (d *xrayCoreDriver) verifyXraySyncRuntime(ctx context.Context, old xrayLocalState, desired xrayDesired, target string) error {
	image, err := old.imageForVersion(desired.ImageVersion)
	if err != nil {
		return errLiveRequiresRestart
	}
	out, err := d.xraySyncDockerOutput(ctx, "inspect", "--format", "{{.State.Running}} {{.Config.Image}}", xrayChildName)
	if err != nil || strings.TrimSpace(string(out)) != "true "+image {
		return errLiveRequiresRestart
	}
	for _, tag := range desired.ManagedInboundTags {
		if err = d.verifyXraySyncInbound(ctx, target, tag); err != nil {
			return err
		}
	}
	return nil
}

func (d *xrayCoreDriver) verifyXraySyncInbound(ctx context.Context, target, tag string) error {
	out, err := d.xraySyncAPI(ctx, "inboundusercount", "-s", target, "-tag="+tag)
	var count map[string]json.RawMessage
	if err != nil || json.Unmarshal(out, &count) != nil || count == nil {
		return errLiveRequiresRestart
	}
	return nil
}

func (d *xrayCoreDriver) runXraySyncUser(ctx context.Context, args ...string) error {
	if len(args) == 0 || (args[0] != "adu" && args[0] != "rmu") {
		return errors.New("invalid Xray subscription sync command")
	}
	out, err := d.xraySyncAPI(ctx, args...)
	if err != nil || !xraySyncUserAcknowledged(args[0], out) {
		return errors.New("Xray did not confirm the requested account change")
	}
	return nil
}

// Xray may exit zero when AlterInbound failed. Only the single-account count
// is authoritative; never forward raw CLI output to logs or Panel.
func xraySyncUserAcknowledged(command string, out []byte) bool {
	report := strings.TrimSpace(string(out))
	line := report[strings.LastIndexByte(report, '\n')+1:]
	return (command == "adu" && line == "Added 1 user(s) in total.") ||
		(command == "rmu" && line == "Removed 1 user(s) in total.")
}

func (d *xrayCoreDriver) xraySyncAPI(ctx context.Context, args ...string) ([]byte, error) {
	return d.xraySyncDockerOutput(ctx, append([]string{"exec", xrayChildName, "/usr/local/bin/xray", "api"}, args...)...)
}

func (d *xrayCoreDriver) xraySyncDockerOutput(ctx context.Context, args ...string) ([]byte, error) {
	if d.socket != "/run/user/1000/docker.sock" {
		return nil, errors.New("unexpected Docker socket")
	}
	call, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	return exec.CommandContext(call, "docker", append([]string{"--host", "unix://" + d.socket}, args...)...).Output()
}
