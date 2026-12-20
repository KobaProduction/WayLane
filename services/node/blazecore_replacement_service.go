package main

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"strconv"
	"time"
)

type blazeReplacementEngine interface {
	PrepareArchiveRelease(context.Context, blazeArchiveReleaseRequest) (blazeArchivePrepared, error)
	RecheckArchiveRelease(context.Context, *blazeArchivePrepared, []byte) error
	VerifyPreparedArchive(context.Context, blazeArchivePrepared) error
	replacementPrior(context.Context, int, string) (blazeReplacementPrior, []byte, blazeProfileJournal, error)
	replacementBaseline(context.Context, int, string) (blazeReplacementPrior, []byte, blazeProfileJournal, error)
	activateArchiveReplacement(context.Context, blazeReplacementJournal, blazeProfileJournal, blazeArchiveCommitPermit) (blazeReplacementPrior, error)
	restoreArchivePrior(context.Context, blazeReplacementJournal) (blazeReplacementPrior, error)
}

var errBlazeArchiveCommitExpired = errors.New("BlazeCore replacement commit authorization expired")
var errBlazeArchivePriorChanged = errors.New("BlazeCore prior changed before replacement stop")
var errBlazeArchiveUnstartedRecovery = errors.New("BlazeCore unstarted candidate recovery not confirmed")

// The current authenticated replacement session authorizes only the first
// physical stop and only until the Panel's fixed confirm deadline.
type blazeArchiveCommitPermit struct {
	session  context.Context
	deadline int64
}

func (p blazeArchiveCommitPermit) current() bool {
	return p.session != nil && p.session.Err() == nil && time.Now().Unix() < p.deadline
}

func (p blazeArchiveCommitPermit) stopContext(work context.Context) (context.Context, func(), error) {
	if !p.current() || work.Err() != nil {
		return nil, nil, errBlazeArchiveCommitExpired
	}
	stop, cancel := context.WithDeadline(p.session, time.Unix(p.deadline, 0))
	detach := context.AfterFunc(work, cancel)
	cleanup := func() { detach(); cancel() }
	if stop.Err() != nil {
		cleanup()
		return nil, nil, errBlazeArchiveCommitExpired
	}
	return stop, cleanup, nil
}

func blazeArchiveDriverSupported(drivers map[string]coreDriver) bool {
	driver, ok := drivers[blazeCoreID].(*blazeCoreDriver)
	if !ok || driver == nil || !blazeDriverSupported() {
		return false
	}
	_, supported := driver.engine.(blazeReplacementEngine)
	return supported
}

func (d *blazeCoreDriver) applyBlazeReplacement(ctx context.Context, message *controlEnvelope) map[string]any {
	req, err := decodeBlazeReplacement(message)
	if err != nil {
		return nil
	}
	engine, ok := d.engine.(blazeReplacementEngine)
	if !ok || !d.replacementMu.TryLock() {
		return replacementFailure(req, "replacement_unavailable")
	}
	defer d.replacementMu.Unlock()

	old, err := readBlazeReplacementJournal(d.stateDir)
	if err != nil {
		return replacementFailure(req, "replacement_journal_unavailable")
	}
	if message.Operation == "prepare" {
		return d.prepareBlazeReplacement(ctx, engine, req, old)
	}
	return d.confirmBlazeReplacement(ctx, engine, req, old)
}

func replacementFailure(req blazeReplacementRequest, code string) map[string]any {
	payload := map[string]any{"operation_id": req.OperationID, "status": "failed", "error_code": code}
	if req.PreparedFingerprint != "" {
		payload["prepared_fingerprint"] = req.PreparedFingerprint
	}
	return payload
}

func replacementResult(j blazeReplacementJournal) map[string]any {
	p := j.Prepared
	fields := map[string]any{"operation_id": j.Request.OperationID, "status": j.Phase,
		"prepared_fingerprint": j.Fingerprint, "archive_digest": j.Request.Artifact.ArchiveDigest,
		"launcher_image": p.Launcher, "version": p.Version,
		"executable_digest": canonicalBlazeExecutableDigest(p.ExecutableDigest)}
	if j.Active != nil {
		fields["applied_generation"] = j.Active.Generation
		fields["profile_revision"] = j.Active.ProfileRevision
		fields["runtime_epoch"] = j.Active.Epoch
		fields["native_generation"] = strconv.FormatUint(j.Active.NativeGeneration, 10)
	}
	if j.Phase == "rolled_back" && j.Active != nil {
		fields["rollback_epoch_unchanged"] = j.Active.Epoch == j.Prior.Epoch && j.Active.NativeGeneration == j.Prior.NativeGeneration
	}
	if j.Phase == "rollback_unknown" {
		fields["error_code"] = "replacement_recovery_required"
	}
	return fields
}

func (d *blazeCoreDriver) captureReplacement(
	ctx context.Context, engine blazeReplacementEngine, req blazeReplacementRequest,
) (blazeReplacementPrior, []byte, blazeProfileJournal, error) {
	state, err := readBlazeState(d.stateDir)
	if err != nil || state.Status != "running" || state.ResultStatus != "running" ||
		state.LastGeneration != req.Baseline.Generation || state.AppliedGeneration != req.Baseline.Generation ||
		state.Image != req.Baseline.localCarrier() {
		return blazeReplacementPrior{}, nil, blazeProfileJournal{}, errors.New("replacement baseline generation changed")
	}
	p, raw, j, err := engine.replacementBaseline(ctx, state.AppliedGeneration, state.Image)
	if err != nil || !req.Baseline.matches(p) || !p.valid() ||
		(state.Image == blazeArchiveLauncher && state.Version != p.Archive.Version) {
		return blazeReplacementPrior{}, nil, blazeProfileJournal{}, errors.New("replacement baseline profile changed")
	}
	return p, raw, j, nil
}

func (d *blazeCoreDriver) readReplacementBaseline(
	ctx context.Context, engine blazeReplacementEngine, req blazeReplacementRequest,
) (blazeReplacementPrior, []byte, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	prior, activeConfig, _, err := d.captureReplacement(ctx, engine, req)
	return prior, activeConfig, err
}

func (d *blazeCoreDriver) prepareBlazeReplacement(
	ctx context.Context, engine blazeReplacementEngine, req blazeReplacementRequest, old blazeReplacementJournal,
) map[string]any {
	if !req.current(time.Now()) {
		return replacementFailure(req, "replacement_expired")
	}
	if old.Phase == "switching" || old.Phase == "rollback_unknown" ||
		(old.Phase == "prepared" && old.preparationCurrent(time.Now()) && old.RequestHash != req.hash()) {
		return replacementFailure(req, "replacement_in_progress")
	}
	prior, config, err := d.readReplacementBaseline(ctx, engine, req)
	if err != nil {
		return replacementFailure(req, "replacement_baseline_changed")
	}
	if old.Phase == "prepared" && old.RequestHash == req.hash() && old.Prior == prior {
		if !old.preparationCurrent(time.Now()) {
			return replacementFailure(req, "replacement_commit_expired")
		}
		return d.repeatArchivePreparation(ctx, engine, old)
	}
	if old.Request.OperationID == req.OperationID {
		return replacementFailure(req, "replacement_operation_conflict")
	}
	return d.stageArchiveCandidate(ctx, engine, req, prior, config)
}

func (d *blazeCoreDriver) repeatArchivePreparation(
	ctx context.Context, engine blazeReplacementEngine, old blazeReplacementJournal,
) map[string]any {
	if engine.VerifyPreparedArchive(ctx, old.Prepared) != nil {
		return replacementFailure(old.Request, "replacement_proof_changed")
	}
	prior, _, err := d.readReplacementBaseline(ctx, engine, old.Request)
	if err != nil || prior != old.Prior || ctx.Err() != nil || !old.preparationCurrent(time.Now()) {
		return replacementFailure(old.Request, "replacement_baseline_changed")
	}
	return replacementResult(old)
}

func (d *blazeCoreDriver) stageArchiveCandidate(
	ctx context.Context, engine blazeReplacementEngine, req blazeReplacementRequest, prior blazeReplacementPrior, config []byte,
) map[string]any {
	prepared, err := engine.PrepareArchiveRelease(ctx, req.archive())
	if err != nil || prepareArchiveConfig(ctx, engine, &prepared, prior, config) != nil {
		return replacementFailure(req, "replacement_preflight_failed")
	}
	return d.recordArchivePreparation(ctx, engine, req, prior, prepared)
}

func prepareArchiveConfig(
	ctx context.Context, engine blazeReplacementEngine, p *blazeArchivePrepared, prior blazeReplacementPrior, config []byte,
) error {
	if prior.ProfileRevision == 0 {
		return preflightUnboundArchiveSeed(ctx, engine, p, prior.Image, config)
	}
	var document map[string]json.RawMessage
	if json.Unmarshal(config, &document) != nil || string(document["version"]) != "1" {
		return errors.New("an approved JSON v1 profile is required for archive replacement")
	}
	management, err := newArchiveProfileManagement(p.Directory)
	if err != nil {
		return err
	}
	document["management"] = management
	raw, err := json.Marshal(document)
	if err != nil {
		return err
	}
	if err := copyBlazeIdentities(p.Directory, prior.Generation, raw); err != nil {
		return err
	}
	return engine.RecheckArchiveRelease(ctx, p, raw)
}

func preflightUnboundArchiveSeed(ctx context.Context, engine blazeReplacementEngine, p *blazeArchivePrepared, image string, config []byte) error {
	if !blazeImageRE.MatchString(image) {
		return engine.VerifyPreparedArchive(ctx, *p)
	}
	// The baseline already verified this exact private config and no active
	// grant. Accept only the historical canonical managed default, never a
	// projection of a custom/assigned legacy profile into a blank core.
	var entries []struct{ Secret string }
	if json.Unmarshal(config, &entries) != nil || len(entries) != 3 {
		return errors.New("BlazeCore legacy managed seed is not canonical")
	}
	fresh, err := readBlazePrivateFile(filepath.Join(p.Directory, "admin-token"), 64)
	if err != nil {
		return err
	}
	migrated, err := migrateBlazeArchiveLegacySeed(config, entries[2].Secret, string(fresh), true)
	if err != nil {
		return err
	}
	return engine.RecheckArchiveRelease(ctx, p, migrated)
}

func newArchiveProfileManagement(dir string) (json.RawMessage, error) {
	secret, err := readBlazePrivateFile(filepath.Join(dir, "admin-token"), 64)
	if err != nil || !blazeSecretRE.Match(secret) {
		return nil, errors.New("archive stage bearer unavailable")
	}
	private, err := blazeManagedDocumentConfig(blazeContainerSocketDir, string(secret))
	if err != nil {
		return nil, err
	}
	var bootstrap map[string]json.RawMessage
	err = json.Unmarshal(private, &bootstrap)
	return bootstrap["management"], err
}

func (d *blazeCoreDriver) recordArchivePreparation(
	ctx context.Context, engine blazeReplacementEngine, req blazeReplacementRequest,
	prior blazeReplacementPrior, prepared blazeArchivePrepared,
) map[string]any {
	d.mu.Lock()
	defer d.mu.Unlock()
	check, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	now, _, _, err := d.captureReplacement(check, engine, req)
	if err != nil || now != prior || ctx.Err() != nil || !req.current(time.Now()) {
		return replacementFailure(req, "replacement_baseline_changed")
	}
	raw, err := readBlazePrivateFile(filepath.Join(prepared.Directory, "config", "config.json"), 192000)
	if err != nil || canonicalBlazeExecutableDigest(prepared.ConfigDigest) != "sha256:"+hashBlazeReplacementBytes(raw) {
		return replacementFailure(req, "replacement_proof_changed")
	}
	j := blazeReplacementJournal{Request: req, RequestHash: req.hash(), Prior: prior,
		Prepared: prepared, ConfigHash: hashBlazeReplacementBytes(raw), Phase: "prepared"}
	j.Fingerprint = j.fingerprint()
	if writeBlazeReplacementJournal(d.stateDir, j) != nil {
		return replacementFailure(req, "replacement_journal_unavailable")
	}
	return replacementResult(j)
}

func (d *blazeCoreDriver) confirmBlazeReplacement(
	ctx context.Context, engine blazeReplacementEngine, req blazeReplacementRequest, j blazeReplacementJournal,
) map[string]any {
	if j.RequestHash != req.hash() || j.Fingerprint != req.PreparedFingerprint || req.CommitDeadline == nil ||
		(j.CommitDeadline != 0 && j.CommitDeadline != *req.CommitDeadline) {
		return replacementFailure(req, "replacement_proof_changed")
	}
	if j.Phase != "prepared" {
		return d.replayBlazeReplacement(ctx, engine, j)
	}
	permit := blazeArchiveCommitPermit{session: ctx, deadline: *req.CommitDeadline}
	if !req.current(time.Now()) || !permit.current() {
		return replacementFailure(req, "replacement_commit_expired")
	}
	if j.CommitDeadline == 0 {
		j.CommitDeadline = *req.CommitDeadline
		if writeBlazeReplacementJournal(d.stateDir, j) != nil {
			return replacementFailure(req, "replacement_journal_unavailable")
		}
	}
	proof, cleanup, err := permit.stopContext(ctx)
	if err != nil {
		return replacementFailure(req, "replacement_commit_expired")
	}
	err = engine.VerifyPreparedArchive(proof, j.Prepared)
	cleanup()
	if !permit.current() {
		return replacementFailure(req, "replacement_commit_expired")
	}
	if err != nil {
		return replacementFailure(req, "replacement_proof_changed")
	}
	return d.cutoverArchiveReplacement(ctx, engine, req, j, permit)
}

func (d *blazeCoreDriver) cutoverArchiveReplacement(
	ctx context.Context, engine blazeReplacementEngine, req blazeReplacementRequest, j blazeReplacementJournal,
	permit blazeArchiveCommitPermit,
) map[string]any {
	d.mu.Lock()
	defer d.mu.Unlock()
	if !permit.current() || !req.current(time.Now()) {
		return replacementFailure(req, "replacement_commit_expired")
	}
	proof, cleanup, err := permit.stopContext(ctx)
	if err != nil {
		return replacementFailure(req, "replacement_commit_expired")
	}
	prior, _, profile, err := d.captureReplacement(proof, engine, req)
	cleanup()
	if !permit.current() {
		return replacementFailure(req, "replacement_commit_expired")
	}
	if err != nil || prior != j.Prior {
		return replacementFailure(req, "replacement_baseline_changed")
	}
	state, err := readBlazeState(d.stateDir)
	j.Phase, j.PriorState = "switching", &state
	if err != nil || writeBlazeReplacementJournal(d.stateDir, j) != nil {
		return replacementFailure(req, "replacement_journal_unavailable")
	}
	// The fsync above grants no permission to begin a stale operation. The
	// physical stop also checks this same permit after preparing files.
	if !permit.current() {
		return d.cancelUnstartedArchiveReplacement(req, j, "replacement_commit_expired")
	}
	return d.completeArchiveCutover(ctx, engine, req, j, profile, permit)
}

func (d *blazeCoreDriver) completeArchiveCutover(
	ctx context.Context, engine blazeReplacementEngine, req blazeReplacementRequest, j blazeReplacementJournal,
	profile blazeProfileJournal, permit blazeArchiveCommitPermit,
) map[string]any {
	// The engine uses the WSS permit until the first physical stop; only
	// after that may bounded completion or compensation outlive the stream.
	active, err := engine.activateArchiveReplacement(ctx, j, profile, permit)
	switch {
	case errors.Is(err, errBlazeArchiveCommitExpired):
		return d.cancelUnstartedArchiveReplacement(req, j, "replacement_commit_expired")
	case errors.Is(err, errBlazeArchivePriorChanged):
		return d.cancelUnstartedArchiveReplacement(req, j, "replacement_baseline_changed")
	case errors.Is(err, errBlazeArchiveUnstartedRecovery):
		return replacementFailure(req, "replacement_recovery_required")
	case err == nil && d.recordArchiveActive(j, active) == nil:
		d.accessReceipt = blazeSyncReceipt{}
		j.Phase, j.Active = "running", &active
		return replacementResult(j)
	}
	return d.rollbackArchiveReplacement(ctx, engine, *j.PriorState, j)
}

func (d *blazeCoreDriver) cancelUnstartedArchiveReplacement(
	req blazeReplacementRequest, j blazeReplacementJournal, code string,
) map[string]any {
	j.Phase, j.PriorState = "prepared", nil
	if writeBlazeReplacementJournal(d.stateDir, j) != nil {
		return replacementFailure(req, "replacement_journal_unavailable")
	}
	return replacementFailure(req, code)
}

func (d *blazeCoreDriver) recordArchiveActive(j blazeReplacementJournal, active blazeReplacementPrior) error {
	j.Phase, j.Active = "running", &active
	if !j.valid() {
		return errors.New("BlazeCore active archive proof invalid")
	}
	state := blazeState{LastGeneration: active.Generation, AppliedGeneration: active.Generation,
		RequestHash: j.RequestHash, Image: active.Image, Version: j.Prepared.Version,
		Status: "running", ResultStatus: "running"}
	if err := saveBlazeState(d.stateDir, state); err != nil {
		return err
	}
	return writeBlazeReplacementJournal(d.stateDir, j)
}

func (d *blazeCoreDriver) rollbackArchiveReplacement(
	ctx context.Context, engine blazeReplacementEngine, state blazeState, j blazeReplacementJournal,
) map[string]any {
	recover, cancel := context.WithTimeout(context.WithoutCancel(ctx), 60*time.Second)
	defer cancel()
	prior, err := engine.restoreArchivePrior(recover, j)
	if err == nil && state.AppliedGeneration == prior.Generation && state.Image == prior.Image &&
		saveBlazeState(d.stateDir, state) == nil {
		j.Phase, j.Active = "rolled_back", &prior
		if prior.Epoch != j.Prior.Epoch {
			d.accessReceipt = blazeSyncReceipt{}
		}
		if writeBlazeReplacementJournal(d.stateDir, j) == nil {
			return replacementResult(j)
		}
	}
	j.Phase, j.Active = "rollback_unknown", nil
	_ = writeBlazeReplacementJournal(d.stateDir, j)
	return replacementResult(j)
}

func (d *blazeCoreDriver) replayBlazeReplacement(
	ctx context.Context, engine blazeReplacementEngine, j blazeReplacementJournal,
) map[string]any {
	d.mu.Lock()
	defer d.mu.Unlock()
	// Only an exact repeat of the confirmed operation can recover a crash
	// after durable intent. Reconcile back to the recorded owner, not to an
	// assumed successful candidate or a generic stop/deploy.
	if j.Phase == "switching" && j.validPriorState() {
		return d.rollbackArchiveReplacement(ctx, engine, *j.PriorState, j)
	}
	if j.Active != nil {
		current, _, _, err := engine.replacementPrior(ctx, j.Active.Generation, j.Active.Image)
		state, stateErr := readBlazeState(d.stateDir)
		if err == nil && stateErr == nil && current == *j.Active &&
			state.AppliedGeneration == current.Generation && state.Status == "running" {
			return replacementResult(j)
		}
	}
	j.Phase, j.Active = "rollback_unknown", nil
	return replacementResult(j)
}

func (d *blazeCoreDriver) fencedArchiveLifecycle() bool {
	if _, ok := d.engine.(blazeReplacementEngine); !ok {
		return false
	}
	j, err := readBlazeReplacementJournal(d.stateDir)
	return err != nil || j.Phase == "switching" || j.Phase == "rollback_unknown"
}
