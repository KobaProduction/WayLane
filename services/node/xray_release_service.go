package main

import (
	"context"
	"encoding/json"
	"errors"
	"time"
)

func (d *xrayCoreDriver) xrayReleaseMutationFenced() bool {
	j, err := readXrayReleaseJournal(d.stateDir)
	return err != nil || j.Phase == "switching" || j.Phase == "rollback_unknown"
}

func xrayReleaseFailure(r xrayReleaseRequest, code string) (map[string]any, string, string) {
	p := map[string]any{"operation_id": r.OperationID}
	if r.PreparedFingerprint != "" {
		p["prepared_fingerprint"] = r.PreparedFingerprint
	}
	return p, "failed", code
}

func xrayReleaseResult(j xrayReleaseJournal) (map[string]any, string, string) {
	p := map[string]any{"operation_id": j.Request.OperationID, "prepared_fingerprint": j.Fingerprint}
	if j.Phase == "rollback_unknown" {
		return p, j.Phase, "xray_release_recovery_required"
	}
	if j.Active != nil {
		p["image"], p["version"], p["applied_generation"] = j.Active.DigestPin, j.Active.Version, j.Active.Generation
	} else {
		p["image"], p["version"] = j.Request.Artifact.Image, j.Request.Artifact.Version
		p["prior_image"] = j.Prior.DigestPin
	}
	return p, j.Phase, ""
}

func (d *xrayCoreDriver) applyXrayRelease(ctx context.Context, m *controlEnvelope) (map[string]any, string, string) {
	req, err := decodeXrayReleaseEnvelope(m)
	if err != nil {
		return nil, "", ""
	}
	if !d.releaseMu.TryLock() {
		return xrayReleaseFailure(req, "xray_release_busy")
	}
	defer d.releaseMu.Unlock()
	j, err := readXrayReleaseJournal(d.stateDir)
	if err != nil {
		return xrayReleaseFailure(req, "xray_release_journal_unavailable")
	}
	runtime := xrayReleaseRuntime{dir: d.stateDir, socket: d.socket}
	switch m.Operation {
	case "prepare":
		return d.prepareXrayRelease(ctx, runtime, req, j)
	case "observe":
		return d.observeXrayRelease(ctx, runtime, req, j)
	default:
		return d.confirmXrayRelease(ctx, runtime, req, j)
	}
}

func (d *xrayCoreDriver) captureXrayRelease(ctx context.Context, r xrayReleaseRuntime, req xrayReleaseRequest) (xrayLocalState, xrayReleaseObservation, error) {
	var p xrayReleaseObservation
	s, err := readXrayState(d.stateDir)
	if err != nil || s.Generation != req.Baseline.Generation || s.ImageVersion != req.Baseline.ImageVersion {
		return s, p, errXrayReleaseRuntime
	}
	p, err = r.capture(ctx, s)
	return s, p, err
}

func (d *xrayCoreDriver) readXrayReleaseBaseline(ctx context.Context, r xrayReleaseRuntime, req xrayReleaseRequest) (xrayReleaseObservation, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	_, prior, err := d.captureXrayRelease(ctx, r, req)
	return prior, err
}

func (d *xrayCoreDriver) prepareXrayRelease(
	ctx context.Context, r xrayReleaseRuntime, req xrayReleaseRequest, old xrayReleaseJournal,
) (map[string]any, string, string) {
	now := time.Now()
	if ctx.Err() != nil || !req.current(now) {
		return xrayReleaseFailure(req, "xray_release_expired")
	}
	oldReady := old.Phase == "prepared" && old.Request.current(now) && (old.Deadline == 0 || old.Deadline > now.Unix())
	if old.Phase == "switching" || old.Phase == "rollback_unknown" || (oldReady && old.Request != req) {
		return xrayReleaseFailure(req, "xray_release_busy")
	}
	prior, err := d.readXrayReleaseBaseline(ctx, r, req)
	if err != nil {
		return xrayReleaseFailure(req, "xray_release_baseline_unavailable")
	}
	if old.Request.OperationID == req.OperationID {
		if !oldReady || old.Request != req || old.Prior != prior {
			return xrayReleaseFailure(req, "xray_release_stale")
		}
		return d.finishXrayReleasePrepare(ctx, r, old)
	}
	id, err := r.stageImage(ctx, req.Artifact)
	if err != nil {
		return xrayReleaseFailure(req, "xray_release_artifact_unavailable")
	}
	j := xrayReleaseJournal{Request: req, Prior: prior, CandidateID: id, Phase: "prepared"}
	j.Fingerprint = j.fingerprint()
	return d.finishXrayReleasePrepare(ctx, r, j)
}

func (d *xrayCoreDriver) finishXrayReleasePrepare(
	ctx context.Context, r xrayReleaseRuntime, j xrayReleaseJournal,
) (map[string]any, string, string) {
	req := j.Request
	if r.preflight(ctx, req.Artifact, j.CandidateID) != nil {
		return xrayReleaseFailure(req, "xray_release_preflight_failed")
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	_, prior, err := d.captureXrayRelease(ctx, r, req)
	now := time.Now()
	if err != nil || prior != j.Prior || ctx.Err() != nil || !req.current(now) ||
		(j.Deadline != 0 && j.Deadline <= now.Unix()) {
		return xrayReleaseFailure(req, "xray_release_stale")
	}
	if writeXrayReleaseJournal(d.stateDir, j) != nil {
		return xrayReleaseFailure(req, "xray_release_journal_unavailable")
	}
	return xrayReleaseResult(j)
}

func (d *xrayCoreDriver) confirmXrayRelease(
	ctx context.Context, r xrayReleaseRuntime, req xrayReleaseRequest, j xrayReleaseJournal,
) (map[string]any, string, string) {
	if j.Request != req.basis() || j.Fingerprint != req.PreparedFingerprint || req.CommitDeadline == nil ||
		(j.Deadline != 0 && j.Deadline != *req.CommitDeadline) {
		return xrayReleaseFailure(req, "xray_release_stale")
	}
	if j.Phase != "prepared" {
		return d.observeXrayRelease(ctx, r, req, j)
	}
	p := xrayReleasePermit{ctx: ctx, deadline: *req.CommitDeadline}
	if !p.current() || !req.current(time.Now()) {
		return xrayReleaseFailure(req, "xray_release_commit_expired")
	}
	if j.Deadline == 0 {
		j.Deadline = *req.CommitDeadline
		if writeXrayReleaseJournal(d.stateDir, j) != nil {
			return xrayReleaseFailure(req, "xray_release_journal_unavailable")
		}
	}
	proof, finish := p.proofContext()
	err := r.preflight(proof, req.Artifact, j.CandidateID)
	finish()
	if !p.current() {
		return xrayReleaseFailure(req, "xray_release_commit_expired")
	}
	if err != nil {
		return xrayReleaseFailure(req, "xray_release_preflight_failed")
	}
	return d.switchXrayRelease(ctx, r, req, j, p)
}

func (d *xrayCoreDriver) switchXrayRelease(
	ctx context.Context, r xrayReleaseRuntime, req xrayReleaseRequest, j xrayReleaseJournal, p xrayReleasePermit,
) (map[string]any, string, string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	proof, finish := p.proofContext()
	state, prior, err := d.captureXrayRelease(proof, r, req)
	finish()
	if !p.current() {
		return xrayReleaseFailure(req, "xray_release_commit_expired")
	}
	if err != nil || prior != j.Prior {
		return xrayReleaseFailure(req, "xray_release_stale")
	}
	j.Phase, j.Previous = "switching", &state
	if writeXrayReleaseJournal(d.stateDir, j) != nil {
		return xrayReleaseFailure(req, "xray_release_journal_unavailable")
	}
	active, err := r.activate(ctx, j, p)
	if errors.Is(err, errXrayNoCutover) {
		return d.cancelUnstartedXray(req, j, p)
	}
	if err == nil && d.finishXrayReleaseRunning(j, active) == nil {
		j.Phase, j.Active = "running", &active
		return xrayReleaseResult(j)
	}
	return d.recoverXrayRelease(ctx, r, j)
}

func (d *xrayCoreDriver) cancelUnstartedXray(req xrayReleaseRequest, j xrayReleaseJournal, p xrayReleasePermit) (map[string]any, string, string) {
	j.Phase, j.Previous = "prepared", nil
	if writeXrayReleaseJournal(d.stateDir, j) != nil {
		return xrayReleaseFailure(req, "xray_release_journal_unavailable")
	}
	if !p.current() {
		return xrayReleaseFailure(req, "xray_release_commit_expired")
	}
	return xrayReleaseFailure(req, "xray_release_stale")
}

func nextXrayReleaseState(j xrayReleaseJournal) xrayLocalState {
	s := *j.Previous
	s.Generation, s.ImageVersion, s.ImagePin = j.Request.TargetGeneration, j.Request.Artifact.Version, j.Request.Artifact.Image
	s.Status, s.Error, s.SyncFingerprint = "running", "", ""
	return s
}

func saveXrayReleaseState(dir string, s xrayLocalState) error {
	path, err := privateXrayFile(dir, "state.json")
	if err != nil {
		return err
	}
	raw, err := json.Marshal(s)
	if err != nil {
		return err
	}
	return writeBlazePrivate(path, raw)
}

func (d *xrayCoreDriver) finishXrayReleaseRunning(j xrayReleaseJournal, active xrayReleaseObservation) error {
	j.Phase, j.Active = "running", &active
	if !j.valid() {
		return errXrayReleaseRuntime
	}
	if err := saveXrayReleaseState(d.stateDir, nextXrayReleaseState(j)); err != nil {
		return err
	}
	return writeXrayReleaseJournal(d.stateDir, j)
}

func (d *xrayCoreDriver) recoverXrayRelease(ctx context.Context, r xrayReleaseRuntime, j xrayReleaseJournal) (map[string]any, string, string) {
	recover, cancel := context.WithTimeout(context.WithoutCancel(ctx), 60*time.Second)
	defer cancel()
	if !d.xrayReleaseHasRecoverableState(j) {
		return d.xrayReleaseUnknown(j)
	}
	observed, err := r.rollback(recover, j)
	if err == nil && sameXrayPrior(j.Prior, observed) && saveXrayReleaseState(d.stateDir, *j.Previous) == nil {
		j.Phase, j.Active = "rolled_back", &observed
		if writeXrayReleaseJournal(d.stateDir, j) == nil {
			return xrayReleaseResult(j)
		}
	}
	return d.xrayReleaseUnknown(j)
}

func (d *xrayCoreDriver) xrayReleaseHasRecoverableState(j xrayReleaseJournal) bool {
	state, err := readXrayState(d.stateDir)
	if err != nil || j.Previous == nil {
		return false
	}
	current := hashBlazeReplacementJSON(state)
	return current == hashBlazeReplacementJSON(*j.Previous) || current == hashBlazeReplacementJSON(nextXrayReleaseState(j))
}

func (d *xrayCoreDriver) xrayReleaseUnknown(j xrayReleaseJournal) (map[string]any, string, string) {
	j.Phase, j.Active = "rollback_unknown", nil
	_ = writeXrayReleaseJournal(d.stateDir, j)
	return xrayReleaseResult(j)
}

// Starting the Node with a journaled switching intent never replays a
// confirmation. The only possible change is compensation to the exact prior
// owned child. This is called once before creating the first WSS connection.
func (d *xrayCoreDriver) recoverInterruptedXrayRelease(ctx context.Context, r xrayReleaseRuntime) {
	if ctx.Err() != nil {
		return
	}
	d.releaseMu.Lock()
	defer d.releaseMu.Unlock()
	d.mu.Lock()
	defer d.mu.Unlock()
	j, err := readXrayReleaseJournal(d.stateDir)
	if err == nil && j.Phase == "switching" {
		_, _, _ = d.recoverXrayRelease(ctx, r, j)
	}
}

func (d *xrayCoreDriver) observeXrayRelease(
	ctx context.Context, r xrayReleaseRuntime, req xrayReleaseRequest, j xrayReleaseJournal,
) (map[string]any, string, string) {
	if j.Request != req.basis() || j.Fingerprint != req.PreparedFingerprint {
		return xrayReleaseFailure(req, "xray_release_stale")
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if j.Phase == "switching" || j.Phase == "rollback_unknown" {
		j.Phase, j.Active = "rollback_unknown", nil
		return xrayReleaseResult(j)
	}
	if j.Phase == "prepared" {
		return d.observeUnstartedXrayRelease(ctx, r, req, j)
	}
	state, err := readXrayState(d.stateDir)
	if err != nil || j.Active == nil {
		return xrayReleaseFailure(req, "xray_release_receipt_stale")
	}
	proof, err := r.capture(ctx, state)
	if err != nil || proof != *j.Active {
		return xrayReleaseFailure(req, "xray_release_receipt_stale")
	}
	return xrayReleaseResult(j)
}

func (d *xrayCoreDriver) observeUnstartedXrayRelease(
	ctx context.Context, r xrayReleaseRuntime, req xrayReleaseRequest, j xrayReleaseJournal,
) (map[string]any, string, string) {
	if j.Deadline > time.Now().Unix() {
		return xrayReleaseFailure(req, "xray_release_observation_pending")
	}
	_, proof, err := d.captureXrayRelease(ctx, r, req)
	if err != nil || ctx.Err() != nil || proof != j.Prior {
		return xrayReleaseFailure(req, "xray_release_receipt_stale")
	}
	fields, status, code := xrayReleaseFailure(req, "xray_release_not_started")
	fields["image"], fields["version"], fields["applied_generation"] = proof.DigestPin, proof.Version, proof.Generation
	return fields, status, code
}
