package main

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const replaceTestNode = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const replaceTestOp = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
const replaceTestEpoch = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
const replaceTestNewEpoch = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"

func archiveTestRequest() blazeReplacementRequest {
	return blazeReplacementRequest{
		OperationID:      replaceTestOp,
		Baseline:         blazeReplacementBaseline{NodeUUID: replaceTestNode, Generation: 9, PriorImage: blazeStableImage},
		TargetGeneration: 10, ExpiresAt: time.Now().Add(10 * time.Minute).Unix(),
		Artifact: blazeReplacementArtifact{Provider: "github_linux_amd64_archive_v1",
			ReleaseID: 11, Tag: "v0.33", Version: "0.33", SourceSHA: strings.Repeat("a", 40),
			AssetID: 22, AssetName: "blazecore-linux-amd64.tar.gz", AssetSize: 12345,
			ArchiveDigest: "sha256:" + strings.Repeat("b", 64), LauncherImage: blazeArchiveLauncher},
	}
}

func archiveTestWire(t *testing.T, r blazeReplacementRequest, action string) *controlEnvelope {
	t.Helper()
	raw, _ := json.Marshal(r)
	var fields map[string]any
	if err := json.Unmarshal(raw, &fields); err != nil {
		t.Fatal(err)
	}
	msg, err := newControlMessage(replaceTestNode, blazeReplacementKind, blazeCoreID, uint64(r.Baseline.Generation), fields)
	if err != nil {
		t.Fatal(err)
	}
	msg.Operation = action
	return msg
}

func TestArchiveReplacementWireBindsPriorAndExactArtifact(t *testing.T) {
	req := archiveTestRequest()
	wire := archiveTestWire(t, req, "prepare")
	got, err := decodeBlazeReplacement(wire)
	if err != nil || got.hash() != req.hash() {
		t.Fatalf("wire rejected or changed: %v", err)
	}
	wire.Generation++
	if _, err := decodeBlazeReplacement(wire); err == nil {
		t.Fatal("accepted wrong prior generation")
	}
	wire = archiveTestWire(t, req, "confirm")
	if _, err := decodeBlazeReplacement(wire); err == nil {
		t.Fatal("accepted confirm without prepared fingerprint")
	}
	req.Artifact.LauncherImage = "gcr.io/distroless/cc-debian13:nonroot"
	if _, err := decodeBlazeReplacement(archiveTestWire(t, req, "prepare")); err == nil {
		t.Fatal("accepted mutable unsigned launcher")
	}
}

type archiveReplacementFixture struct {
	blazeEngine
	prepared                  blazeArchivePrepared
	active, prior             blazeReplacementPrior
	verify                    func() error
	beforeStop                func(blazeReplacementJournal)
	activateErr, restoreErr   error
	activations, restorations int
}

func (f *archiveReplacementFixture) PrepareArchiveRelease(
	_ context.Context, req blazeArchiveReleaseRequest,
) (blazeArchivePrepared, error) {
	f.prepared.Release = req
	return f.prepared, nil
}

func (f *archiveReplacementFixture) RecheckArchiveRelease(ctx context.Context, p *blazeArchivePrepared, raw []byte) error {
	if err := f.VerifyPreparedArchive(ctx, *p); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(p.Directory, "config", "config.json"), raw, 0600); err != nil {
		return err
	}
	p.ConfigDigest = "sha256:" + hashBlazeReplacementBytes(raw)
	f.prepared = *p
	return nil
}

func (f *archiveReplacementFixture) VerifyPreparedArchive(context.Context, blazeArchivePrepared) error {
	if f.verify != nil {
		return f.verify()
	}
	return nil
}

func (f *archiveReplacementFixture) replacementPrior(
	_ context.Context, generation int, image string,
) (blazeReplacementPrior, []byte, blazeProfileJournal, error) {
	if f.active.Generation != generation || f.active.Image != image {
		return blazeReplacementPrior{}, nil, blazeProfileJournal{}, errors.New("wrong active core")
	}
	raw, err := blazeManagedConfig(blazeContainerSocketDir, strings.Repeat("a", 64))
	return f.active, raw, blazeProfileJournal{}, err
}

func (f *archiveReplacementFixture) replacementBaseline(ctx context.Context, generation int, image string) (blazeReplacementPrior, []byte, blazeProfileJournal, error) {
	return f.replacementPrior(ctx, generation, image)
}

func (f *archiveReplacementFixture) activateArchiveReplacement(
	ctx context.Context, j blazeReplacementJournal, _ blazeProfileJournal, permit blazeArchiveCommitPermit,
) (blazeReplacementPrior, error) {
	if f.beforeStop != nil {
		f.beforeStop(j)
	}
	_, cleanup, err := permit.stopContext(ctx)
	if err != nil {
		return blazeReplacementPrior{}, err
	}
	defer cleanup()
	f.activations++
	if f.activateErr != nil {
		return blazeReplacementPrior{}, f.activateErr
	}
	epoch := replaceTestNewEpoch
	if f.active.Epoch == epoch {
		epoch = replaceTestEpoch
	}
	f.active = blazeReplacementPrior{ChildID: strings.Repeat("c", 64), Generation: j.Request.TargetGeneration,
		Image: f.prepared.Launcher, ConfigHash: j.ConfigHash, Epoch: epoch, NativeGeneration: 1,
		Archive: f.prepared.priorArchiveIdentity()}
	return f.active, nil
}

func (f *archiveReplacementFixture) restoreArchivePrior(
	_ context.Context, _ blazeReplacementJournal,
) (blazeReplacementPrior, error) {
	f.restorations++
	if f.restoreErr != nil {
		return blazeReplacementPrior{}, f.restoreErr
	}
	f.active = f.prior
	f.active.Epoch, f.active.NativeGeneration = replaceTestNewEpoch, 1
	return f.active, nil
}

func newArchiveReplacementFixture(t *testing.T) (*blazeCoreDriver, *archiveReplacementFixture) {
	t.Helper()
	stateDir := t.TempDir()
	stage := filepath.Join(stateDir, "blazecore", "a-fixture")
	raw := []byte("{\"fixture\":true}")
	if err := os.Chmod(stateDir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(stage, "config"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(stage, "admin-token"), []byte(strings.Repeat("e", 64)), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(stage, "config", "config.json"), raw, 0600); err != nil {
		t.Fatal(err)
	}
	f := &archiveReplacementFixture{prepared: blazeArchivePrepared{Directory: stage,
		Executable: filepath.Join(stage, "blazecore"), ExecutableDigest: "sha256:" + strings.Repeat("d", 64),
		Launcher: blazeArchiveLauncher, LauncherImageID: "sha256:" + strings.Repeat("e", 64), Version: "0.33",
		ConfigDigest: "sha256:" + hashBlazeReplacementBytes(raw)}}
	f.prior = blazeReplacementPrior{ChildID: strings.Repeat("f", 64), Generation: 9, Image: blazeStableImage,
		ConfigHash: strings.Repeat("1", 64), Epoch: replaceTestEpoch, NativeGeneration: 3}
	f.active = f.prior
	state := blazeState{LastGeneration: 9, AppliedGeneration: 9, RequestHash: strings.Repeat("2", 64),
		Image: blazeStableImage, Status: "running", ResultStatus: "running"}
	if err := saveBlazeState(stateDir, state); err != nil {
		t.Fatal(err)
	}
	return &blazeCoreDriver{engine: f, stateDir: stateDir}, f
}

func prepareArchiveFixture(t *testing.T, driver *blazeCoreDriver) blazeReplacementRequest {
	t.Helper()
	req := archiveTestRequest()
	fields := driver.applyBlazeReplacement(context.Background(), archiveTestWire(t, req, "prepare"))
	fingerprint, ok := fields["prepared_fingerprint"].(string)
	if fields["status"] != "prepared" || !ok || !blazeDockerID.MatchString(fingerprint) {
		t.Fatalf("failed prepare: %#v", fields)
	}
	req.PreparedFingerprint = fingerprint
	deadline := time.Now().Add(180 * time.Second).Unix()
	req.CommitDeadline = &deadline
	return req
}

func TestArchivePrepareRunsOutsideActiveLockAndConfirmIsSingleUse(t *testing.T) {
	driver, f := newArchiveReplacementFixture(t)
	f.verify = func() error {
		if !driver.mu.TryLock() {
			t.Fatal("archive proof held ordinary profile/access lock")
		}
		driver.mu.Unlock()
		return nil
	}
	req := prepareArchiveFixture(t, driver)
	if f.activations != 0 || f.active != f.prior {
		t.Fatal("prepare changed active core")
	}
	wire := archiveTestWire(t, req, "confirm")
	check := func(status string) map[string]any {
		got := driver.applyBlazeReplacement(context.Background(), wire)
		if got["status"] != status {
			t.Fatalf("got %#v, want %s", got, status)
		}
		return got
	}
	check("running")
	check("running")
	if f.activations != 1 {
		t.Fatalf("exact replay activated %d times", f.activations)
	}
	f.active.Epoch = replaceTestEpoch
	check("rollback_unknown")
}

func TestArchiveConfirmNeverStopsWhenProofOrBaselineChanged(t *testing.T) {
	for _, changed := range []string{"proof", "baseline", "request"} {
		t.Run(changed, func(t *testing.T) {
			driver, f := newArchiveReplacementFixture(t)
			req := prepareArchiveFixture(t, driver)
			switch changed {
			case "proof":
				f.verify = func() error { return errors.New("asset changed") }
			case "baseline":
				f.active.NativeGeneration++
			case "request":
				req.Artifact.AssetID++
			}
			got := driver.applyBlazeReplacement(context.Background(), archiveTestWire(t, req, "confirm"))
			if got["status"] != "failed" || f.activations != 0 || f.restorations != 0 {
				t.Fatalf("uncertain mutation: %#v", got)
			}
		})
	}
}

func TestArchiveRollbackRequiresObservedPriorAndNewEpochIsNotPriorLease(t *testing.T) {
	driver, f := newArchiveReplacementFixture(t)
	req := prepareArchiveFixture(t, driver)
	f.activateErr = errors.New("candidate did not become ready")
	got := driver.applyBlazeReplacement(context.Background(), archiveTestWire(t, req, "confirm"))
	if got["status"] != "rolled_back" || f.restorations != 1 || got["runtime_epoch"] != replaceTestNewEpoch ||
		got["applied_generation"] != 9 || got["applied_sync_id"] != nil {
		t.Fatalf("invalid rollback evidence %#v", got)
	}
}

func TestBlazeReplacementWireReceiptDoesNotClaimNewEpochPriorLeases(t *testing.T) {
	payload, status, code := blazeReplacementWireResult(map[string]any{
		"operation_id": replaceTestOp, "status": "rolled_back", "rollback_epoch_unchanged": false,
		"prepared_fingerprint": strings.Repeat("b", 64), "runtime_epoch": replaceTestNewEpoch,
	})
	if status != "rollback_unknown" || code == "" || len(payload) != 2 || payload["status"] != nil ||
		payload["error_code"] != nil || payload["runtime_epoch"] != nil {
		t.Fatalf("unsafe or malformed rollback wire receipt: %q %q %#v", status, code, payload)
	}
}

func TestArchiveReplacementRequiresActualPriorArchiveForNextRelease(t *testing.T) {
	driver, f := newArchiveReplacementFixture(t)
	first := prepareArchiveFixture(t, driver)
	if got := driver.applyBlazeReplacement(context.Background(), archiveTestWire(t, first, "confirm")); got["status"] != "running" {
		t.Fatalf("first replacement did not run: %#v", got)
	}
	second := archiveTestRequest()
	second.OperationID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
	second.Baseline.Generation, second.TargetGeneration = 10, 11
	second.Baseline.PriorImage = blazeArchiveLauncher
	if _, err := decodeBlazeReplacement(archiveTestWire(t, second, "prepare")); err == nil {
		t.Fatal("carrier accepted as old OCI Core")
	}
	second.Baseline.PriorImage = ""
	second.Baseline.PriorArchiveDigest = f.active.Archive.Digest
	second.Baseline.PriorArchiveVersion = f.active.Archive.Version
	second.Baseline.PriorLauncherImage = f.active.Archive.Launcher
	second.Baseline.PriorExecutableDigest = f.active.Archive.ExecutableDigest
	second.Artifact.Version, second.Artifact.Tag, second.Artifact.ArchiveDigest = "0.34", "v0.34", "sha256:"+strings.Repeat("9", 64)
	f.prepared.Version = "0.34"
	prepare := driver.applyBlazeReplacement(context.Background(), archiveTestWire(t, second, "prepare"))
	if prepare["status"] != "prepared" {
		t.Fatalf("actual prior archive not recognized: %#v", prepare)
	}
	second.PreparedFingerprint, _ = prepare["prepared_fingerprint"].(string)
	deadline := time.Now().Add(180 * time.Second).Unix()
	second.CommitDeadline = &deadline
	f.active.Archive.ExecutableDigest = "sha256:" + strings.Repeat("7", 64)
	got := driver.applyBlazeReplacement(context.Background(), archiveTestWire(t, second, "confirm"))
	if got["status"] != "failed" || f.activations != 1 {
		t.Fatalf("changed old archive allowed cutover: %#v", got)
	}
}

func TestArchiveConfirmDeadlineIsScopedAndNotInPreparedIdentity(t *testing.T) {
	req := archiveTestRequest()
	base := req.hash()
	req.PreparedFingerprint = strings.Repeat("3", 64)
	if _, err := decodeBlazeReplacement(archiveTestWire(t, req, "confirm")); err == nil {
		t.Fatal("confirmation accepted without commit deadline")
	}
	deadline := req.ExpiresAt + 1
	req.CommitDeadline = &deadline
	if _, err := decodeBlazeReplacement(archiveTestWire(t, req, "confirm")); err == nil {
		t.Fatal("confirmation outlives exact preparation")
	}
	deadline = req.ExpiresAt
	got, err := decodeBlazeReplacement(archiveTestWire(t, req, "confirm"))
	if err != nil || got.CommitDeadline == nil || *got.CommitDeadline != deadline || got.hash() != base {
		t.Fatalf("confirmation changed prepared identity: %v", err)
	}
	req.PreparedFingerprint = ""
	if _, err := decodeBlazeReplacement(archiveTestWire(t, req, "prepare")); err == nil {
		t.Fatal("prepare accepted a commit-only deadline")
	}
}

func TestArchiveExpiredPreflightAndChangedDeadlineCannotStartCore(t *testing.T) {
	driver, f := newArchiveReplacementFixture(t)
	req := prepareArchiveFixture(t, driver)
	deadline := time.Now().Add(2 * time.Second).Unix()
	req.CommitDeadline = &deadline
	f.verify = func() error {
		timer := time.NewTimer(time.Until(time.Unix(deadline, 0)))
		defer timer.Stop()
		<-timer.C
		return nil
	}
	result := driver.applyBlazeReplacement(context.Background(), archiveTestWire(t, req, "confirm"))
	if result["error_code"] != "replacement_commit_expired" || f.activations != 0 || f.restorations != 0 || f.active != f.prior {
		t.Fatalf("deadline expired inside native proof but changed the old Core: %#v", result)
	}
	j, err := readBlazeReplacementJournal(driver.stateDir)
	if err != nil || j.Phase != "prepared" || j.CommitDeadline != deadline {
		t.Fatalf("accepted deadline not saved separately from preparation: %+v %v", j, err)
	}
	f.verify = nil
	changed := deadline + 60
	req.CommitDeadline = &changed
	result = driver.applyBlazeReplacement(context.Background(), archiveTestWire(t, req, "confirm"))
	if result["error_code"] != "replacement_proof_changed" || f.activations != 0 || f.active != f.prior {
		t.Fatalf("late operation acquired a new deadline: %#v", result)
	}
}

func TestArchiveCanceledAfterDurableSwitchingDoesNotStopOrRestoreOldCore(t *testing.T) {
	driver, f := newArchiveReplacementFixture(t)
	req := prepareArchiveFixture(t, driver)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	f.beforeStop = func(_ blazeReplacementJournal) {
		j, err := readBlazeReplacementJournal(driver.stateDir)
		if err != nil || j.Phase != "switching" {
			t.Fatalf("fixture did not reach durable switch intent before cancellation: %+v %v", j, err)
		}
		cancel()
	}
	result := driver.applyBlazeReplacement(ctx, archiveTestWire(t, req, "confirm"))
	j, err := readBlazeReplacementJournal(driver.stateDir)
	if result["error_code"] != "replacement_commit_expired" || err != nil || j.Phase != "prepared" ||
		f.activations != 0 || f.restorations != 0 || f.active != f.prior {
		t.Fatalf("unsafe stale switch result=%#v journal=%+v err=%v", result, j, err)
	}
}

func TestArchiveExpiredExactConfirmationCanObserveRunningWithoutAnotherStop(t *testing.T) {
	driver, f := newArchiveReplacementFixture(t)
	req := prepareArchiveFixture(t, driver)
	deadline := time.Now().Add(2 * time.Second).Unix()
	req.CommitDeadline = &deadline
	wire := archiveTestWire(t, req, "confirm")
	if result := driver.applyBlazeReplacement(context.Background(), wire); result["status"] != "running" {
		t.Fatalf("first confirmation was not applied: %#v", result)
	}
	timer := time.NewTimer(time.Until(time.Unix(deadline, 0)))
	defer timer.Stop()
	<-timer.C
	if result := driver.applyBlazeReplacement(context.Background(), wire); result["status"] != "running" ||
		f.activations != 1 || f.restorations != 0 {
		t.Fatalf("exact expired terminal replay changed state or lost proof: %#v", result)
	}
}

func TestArchiveDuplicateHelloCancelsOnlyInflightReplacementAuthorization(t *testing.T) {
	driver, f := newArchiveReplacementFixture(t)
	req := prepareArchiveFixture(t, driver)
	started, release := make(chan struct{}), make(chan struct{})
	defer func() {
		select {
		case <-release:
		default:
			close(release)
		}
	}()
	f.verify = func() error { close(started); <-release; return nil }
	stream := newBlazeReplacementStream(context.Background(), replaceTestNode,
		map[string]coreDriver{blazeCoreID: driver}, func(*controlEnvelope) error { return nil })
	hello, _ := newControlMessage(replaceTestNode, "hello_ack", "", 0,
		map[string]any{"server_capabilities": []any{blazeReplacementCapability, blazeActivationCapability}})
	stream.negotiate(hello, true)
	if err := stream.dispatch(archiveTestWire(t, req, "confirm")); err != nil {
		t.Fatal(err)
	}
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("confirmation did not reach native proof")
	}
	stream.negotiate(hello, true)
	close(release)
	stream.close()
	if f.activations != 0 || f.restorations != 0 || f.active != f.prior {
		t.Fatal("duplicate handshake left old pre-stop worker authorized")
	}
	if err := stream.dispatch(archiveTestWire(t, req, "confirm")); err == nil {
		t.Fatal("lost capability was reauthorized by duplicate handshake")
	}
}

type archiveStopBoundaryDocker struct {
	writes int
}

func (d *archiveStopBoundaryDocker) Run(_ context.Context, args ...string) (string, error) {
	switch args[0] {
	case "ps":
		return blazeChildName, nil
	case "inspect":
		return strings.Repeat("f", 64) + "|" + blazeCoreID + "|9|" + blazeStableImage + "|true", nil
	default:
		d.writes++
		return "", errors.New("no Docker mutation is authorized")
	}
}

func TestArchiveRuntimeLastOwnershipProofCanInvalidateStopAuthorization(t *testing.T) {
	// Real local private management transport; the fake Docker runner counts
	// physical changes. No real Core or Docker socket is involved.
	root, err := os.MkdirTemp("", "blaze-stop-boundary-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(root)
	docker := &archiveStopBoundaryDocker{}
	r := &blazeChildRuntime{runner: docker, stateDir: root,
		probe:           func(context.Context, string) error { return nil },
		managementReady: func(context.Context, string) error { return nil }}
	base, err := r.generationDir(9)
	if err != nil {
		t.Fatal(err)
	}
	for _, dir := range []string{base, filepath.Join(base, "run"), filepath.Join(base, "config")} {
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	secret := strings.Repeat("e", 64)
	raw, err := blazeBootstrapConfig(blazeStableImage, secret)
	if err != nil || writeBlazePrivate(filepath.Join(base, "config", "config.json"), raw) != nil ||
		writeBlazePrivate(filepath.Join(base, "admin-token"), []byte(secret)) != nil {
		t.Fatal("cannot make exact old native fixture")
	}
	path := filepath.Join(base, "run", "admin.sock")
	unix, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer unix.Close()
	if err := os.Chmod(path, 0600); err != nil {
		t.Fatal(err)
	}
	session, cancel := context.WithCancel(context.Background())
	defer cancel()
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.Method != http.MethodGet || req.Header.Get("Authorization") != "Bearer "+secret {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		var payload map[string]any
		switch req.URL.Path {
		case "/v1/runtime":
			payload = map[string]any{"epoch": replaceTestEpoch, "generation": 3, "ready": true}
		case "/v1/inbound-access":
			// Session revocation is deliberately after ownership verification
			// starts and before its final, genuine Access reply is handled.
			cancel()
			payload = map[string]any{"epoch": replaceTestEpoch, "revision": 0, "subjects": []any{}}
		default:
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_ = json.NewEncoder(w).Encode(payload)
	})}
	go func() { _ = server.Serve(unix) }()
	defer server.Close()
	j := blazeReplacementJournal{Request: archiveTestRequest(), Prior: blazeReplacementPrior{
		ChildID: strings.Repeat("f", 64), Generation: 9, Image: blazeStableImage, Epoch: replaceTestEpoch,
		NativeGeneration: 3, ConfigHash: hashBlazeReplacementBytes(raw),
	}}
	permit := blazeArchiveCommitPermit{session: session, deadline: time.Now().Add(time.Minute).Unix()}
	err = r.retainReplacementPrior(context.Background(), j, permit)
	if !errors.Is(err, errBlazeArchiveCommitExpired) || session.Err() == nil || docker.writes != 0 {
		t.Fatalf("stale authorization reached physical old stop: err=%v docker writes=%d", err, docker.writes)
	}
}

func TestArchiveUnstartedPromotionReturnsExactStageWithoutOldCoreDockerMutation(t *testing.T) {
	r, p, docker := archivePreparedTestFixture(t)
	req := archiveTestRequest()
	req.TargetGeneration = p.Release.Generation
	req.OperationID = p.Release.OperationID
	j := blazeReplacementJournal{Request: req, Prepared: p, ConfigHash: strings.TrimPrefix(p.ConfigDigest, "sha256:")}
	promoted, err := r.promoteReplacementFiles(j)
	if err != nil || promoted.Directory == p.Directory {
		t.Fatalf("private stage was not promoted for fixture: %v", err)
	}
	err = r.cancelUnstartedArchivePromotion(j, promoted, errBlazeArchiveCommitExpired)
	if !errors.Is(err, errBlazeArchiveCommitExpired) || r.verifyArchiveStageFiles(p) != nil || docker.ranShadow ||
		docker.running || docker.removedID != "" {
		t.Fatalf("expired unstarted stage was not returned without Docker mutations: %v", err)
	}
	if _, err = os.Lstat(promoted.Directory); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("abandoned cutover reserved the next generation")
	}
	if _, err = os.Lstat(filepath.Join(p.Directory, "archive.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("restaged preflight advertised a stale active-proof file")
	}
}
