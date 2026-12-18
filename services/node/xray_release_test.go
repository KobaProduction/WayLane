package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func xrayReleaseTestRequest() xrayReleaseRequest {
	return xrayReleaseRequest{
		OperationID: "702c7788-03ef-41ed-accd-ab2b2880ebcb",
		Baseline:    xrayReleaseBaseline{"702c7788-03ef-41ed-accd-ab2b2880ebcc", 9, "26.10.21"},
		Artifact: xrayReleaseArtifact{xrayReleaseProvider, "ghcr.io/xtls/xray-core@sha256:" + strings.Repeat("a", 64),
			"26.11.9", strings.Repeat("c", 40)},
		TargetGeneration: 10, ExpiresAt: time.Now().Add(10 * time.Minute).Unix(),
	}
}

func xrayReleaseTestEnvelope(t *testing.T, req xrayReleaseRequest, action string) *controlEnvelope {
	t.Helper()
	var fields map[string]any
	raw, _ := json.Marshal(req)
	if err := json.Unmarshal(raw, &fields); err != nil {
		t.Fatal(err)
	}
	m, err := newControlMessage(req.Baseline.NodeUUID, xrayReleaseKind, xrayReleaseCore, uint64(req.Baseline.Generation), fields)
	if err != nil {
		t.Fatal(err)
	}
	m.Operation = action
	return m
}

func TestXrayReleaseStrictImmutableWireAndFixedConfirmation(t *testing.T) {
	req := xrayReleaseTestRequest()
	if got, err := decodeXrayReleaseEnvelope(xrayReleaseTestEnvelope(t, req, "prepare")); err != nil || got != req {
		t.Fatalf("invalid fixture: %v", err)
	}
	wrong := req
	wrong.Artifact.Image = "ghcr.io/xtls/xray-core:latest"
	if _, err := decodeXrayReleaseEnvelope(xrayReleaseTestEnvelope(t, wrong, "prepare")); err == nil {
		t.Fatal("mutable tag accepted")
	}
	wrong = req
	wrong.PreparedFingerprint = strings.Repeat("b", 64)
	if _, err := decodeXrayReleaseEnvelope(xrayReleaseTestEnvelope(t, wrong, "confirm")); err == nil {
		t.Fatal("missing deadline accepted")
	}
	deadline := req.ExpiresAt
	wrong.CommitDeadline = &deadline
	if got, err := decodeXrayReleaseEnvelope(xrayReleaseTestEnvelope(t, wrong, "confirm")); err != nil || got.basis() != req {
		t.Fatalf("valid exact confirm lacked canonical preparation identity: %v", err)
	}
	wrong.PreparedFingerprint = ""
	if _, err := decodeXrayReleaseEnvelope(xrayReleaseTestEnvelope(t, wrong, "prepare")); err == nil {
		t.Fatal("confirm-only deadline leaked into preparation")
	}
}

func TestXrayInstalledReleasePinSurvivesLegacyDesiredAndCannotBeRebound(t *testing.T) {
	req := xrayReleaseTestRequest()
	state := xrayLocalState{ImageVersion: req.Artifact.Version, ImagePin: req.Artifact.Image}
	if ref, err := state.imageForVersion(state.ImageVersion); err != nil || ref != state.ImagePin {
		t.Fatalf("mutable fallback: %s %v", ref, err)
	}
	if legacy := (xrayDesired{ImageVersion: state.ImageVersion}); !legacy.matchesInstalledPin(state) {
		t.Fatal("old desired shape broke")
	}
	desired := xrayDesired{ImageVersion: state.ImageVersion, ImagePin: state.ImagePin}
	if !desired.matchesInstalledPin(state) || desired.matchesInstalledPin(xrayLocalState{}) {
		t.Fatal("unobserved pin was treated as installed")
	}
	desired.ImagePin = "ghcr.io/xtls/xray-core@sha256:" + strings.Repeat("b", 64)
	if desired.matchesInstalledPin(state) {
		t.Fatal("legacy desired silently rebound immutable pin")
	}
	if (xrayDesired{ImageVersion: "26.10.21"}).matchesInstalledPin(state) {
		t.Fatal("legacy desired silently fell back to mutable tag")
	}
}

type xrayReleaseDockerFixture struct {
	dir               string
	req               xrayReleaseRequest
	names             map[string]*xrayReleaseChild
	stopped           int
	started           int
	failSpawn         bool
	cancelDuringProof context.CancelFunc
}

func (f *xrayReleaseDockerFixture) byID(id string) *xrayReleaseChild {
	for _, c := range f.names {
		if c.ID == id {
			return c
		}
	}
	return nil
}

func (f *xrayReleaseDockerFixture) Run(_ context.Context, a ...string) (string, error) {
	switch a[0] {
	case "image":
		if a[len(a)-1] == "sha256:"+strings.Repeat("f", 64) {
			return "linux|amd64|sha256:" + strings.Repeat("f", 64) + "|" + testXrayPriorDigest(), nil
		}
		return "linux|amd64|sha256:" + strings.Repeat("e", 64) + "|" + f.req.Artifact.Image, nil
	case "ps":
		name := strings.TrimSuffix(strings.TrimPrefix(a[3], "name=^/"), "$")
		if f.names[name] != nil {
			return name, nil
		}
		return "", nil
	case "container":
		c := f.names[a[len(a)-1]]
		if c == nil {
			return "", errXrayReleaseRuntime
		}
		running := "false"
		if c.Running {
			running = "true"
		}
		cfg := filepath.Join(f.dir, "xray", "config.json")
		return strings.Join([]string{c.ID, c.ImageID, c.Reference, running, c.StartedAt, c.Operation, strconv.Itoa(c.Generation), cfg, "false", filepath.Dir(cfg), "false"}, "|"), nil
	case "exec":
		c := f.byID(a[1])
		if c == nil || !c.Running {
			return "", errXrayReleaseRuntime
		}
		if a[3] == "version" {
			if c.Reference == f.req.Artifact.Image {
				return "Xray " + f.req.Artifact.Version, nil
			}
			return "Xray " + f.req.Baseline.ImageVersion, nil
		}
		if f.cancelDuringProof != nil {
			f.cancelDuringProof()
		}
		return "{}", nil
	case "stop":
		f.stopped++
		c := f.byID(a[len(a)-1])
		if c == nil {
			return "", errXrayReleaseRuntime
		}
		c.Running = false
		return "", nil
	case "rename":
		for name, c := range f.names {
			if c.ID == a[1] {
				delete(f.names, name)
				f.names[a[2]] = c
				return "", nil
			}
		}
	case "start":
		f.started++
		c := f.byID(a[len(a)-1])
		if c == nil {
			return "", errXrayReleaseRuntime
		}
		c.Running = true
		c.StartedAt = "after-rollback"
		return "", nil
	case "rm":
		for name, c := range f.names {
			if c.ID == a[len(a)-1] {
				delete(f.names, name)
				return "", nil
			}
		}
	case "run":
		if a[1] == "--rm" {
			joined := strings.Join(a, " ")
			if !strings.Contains(joined, "--network none") || !strings.Contains(joined, "--pull never") {
				return "", errors.New("preflight could have used the network or a mutable pull")
			}
			if a[len(a)-1] == "version" {
				return "Xray " + f.req.Artifact.Version, nil
			}
			return "", nil
		}
		if f.failSpawn {
			return "", errXrayReleaseRuntime
		}
		f.names[xrayChildName] = &xrayReleaseChild{ID: strings.Repeat("d", 64), ImageID: "sha256:" + strings.Repeat("e", 64),
			Reference: f.req.Artifact.Image, Operation: f.req.OperationID, Generation: f.req.TargetGeneration, Running: true, StartedAt: "new"}
		return f.names[xrayChildName].ID, nil
	}
	return "", errXrayReleaseRuntime
}

func xrayReleaseTestRuntime(t *testing.T) (*xrayCoreDriver, xrayReleaseRuntime, *xrayReleaseDockerFixture, xrayReleaseRequest) {
	t.Helper()
	req := xrayReleaseTestRequest()
	dir := privateBlazeTestState(t)
	seed := json.RawMessage(`{"inbounds":[{"tag":"sample"}],"outbounds":[{"tag":"direct","protocol":"freedom"}]}`)
	runtime, err := injectXrayControlAPI(seed, xrayControlSocket)
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := privateXrayFile(dir, "config.json")
	if err != nil || writePrivateFile(cfg, runtime) != nil {
		t.Fatal("fixture config was unavailable")
	}
	local := xrayLocalState{Generation: req.Baseline.Generation, ImageVersion: req.Baseline.ImageVersion, Config: seed, Status: "running"}
	if err = saveXrayState(dir, local); err != nil {
		t.Fatal(err)
	}
	ref, _ := xrayImage(req.Baseline.ImageVersion)
	docker := &xrayReleaseDockerFixture{dir: dir, req: req, names: map[string]*xrayReleaseChild{
		xrayChildName: {ID: strings.Repeat("c", 64), ImageID: "sha256:" + strings.Repeat("f", 64), Reference: ref, StartedAt: "old", Running: true},
	}}
	return &xrayCoreDriver{stateDir: dir}, xrayReleaseRuntime{command: docker, dir: dir}, docker, req
}

func TestXrayReleaseFixtureCapturesExactPriorAndReportsOnlyActuallyRunningNew(t *testing.T) {
	d, r, docker, req := xrayReleaseTestRuntime(t)
	ctx := context.Background()
	prepared, status, code := d.prepareXrayRelease(ctx, r, req, xrayReleaseJournal{})
	if status != "prepared" || prepared["prior_image"] != testXrayPriorDigest() || docker.stopped != 0 {
		t.Fatalf("preparation changed live Xray: %s/%s", status, code)
	}
	req.PreparedFingerprint, _ = prepared["prepared_fingerprint"].(string)
	until := time.Now().Add(time.Minute).Unix()
	req.CommitDeadline = &until
	journal, e := readXrayReleaseJournal(d.stateDir)
	if e != nil {
		t.Fatal(e)
	}
	result, status, code := d.confirmXrayRelease(ctx, r, req, journal)
	before := docker.names[xrayRetainedName(req.OperationID)]
	if status != "running" || code != "" || result["image"] != req.Artifact.Image || result["version"] != req.Artifact.Version ||
		result["applied_generation"] != req.TargetGeneration || docker.stopped != 1 || before == nil || before.Running {
		t.Fatalf("actual verified run not committed: %#v %s/%s", result, status, code)
	}
	local, err := readXrayState(d.stateDir)
	if err != nil || local.ImagePin != req.Artifact.Image || hashBlazeReplacementBytes(local.Config) != journal.Prior.ConfigHash {
		t.Fatal("configuration or immutable selected pin lost after install")
	}
}

func TestXrayReleaseFailedCandidateRestoresExactPriorWithoutNewClaim(t *testing.T) {
	d, r, docker, req := xrayReleaseTestRuntime(t)
	old := docker.names[xrayChildName]
	ctx := context.Background()
	prepared, status, code := d.prepareXrayRelease(ctx, r, req, xrayReleaseJournal{})
	if status != "prepared" {
		t.Fatalf("prepare failed: %s", code)
	}
	req.PreparedFingerprint, _ = prepared["prepared_fingerprint"].(string)
	until := time.Now().Add(time.Minute).Unix()
	req.CommitDeadline = &until
	journal, err := readXrayReleaseJournal(d.stateDir)
	if err != nil {
		t.Fatal(err)
	}
	docker.failSpawn = true
	result, status, code := d.confirmXrayRelease(ctx, r, req, journal)
	current := docker.names[xrayChildName]
	if status != "rolled_back" || code != "" || current != old || !old.Running || docker.stopped != 1 || docker.started != 1 ||
		result["version"] != req.Baseline.ImageVersion || result["image"] != testXrayPriorDigest() {
		t.Fatalf("unproven old core restoration: %#v %s/%s", result, status, code)
	}
}

func TestXrayReleaseStaleContextCannotIssueOldRuntimeStop(t *testing.T) {
	d, r, docker, req := xrayReleaseTestRuntime(t)
	state, prior, err := d.captureXrayRelease(context.Background(), r, req)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	docker.cancelDuringProof = cancel
	j := xrayReleaseJournal{Request: req, Prior: prior, Previous: &state}
	permit := xrayReleasePermit{ctx: ctx, deadline: time.Now().Add(time.Minute).Unix()}
	err = r.stopExactPrior(ctx, j, permit)
	if !errors.Is(err, errXrayNoCutover) || docker.stopped != 0 || !docker.names[xrayChildName].Running {
		t.Fatalf("stale authorization attempted stop: %v, stops=%d", err, docker.stopped)
	}
}

func TestXrayReleaseProfileFingerprintIncludesOnlyCheckedPrivateTLS(t *testing.T) {
	_, r, _, _ := xrayReleaseTestRuntime(t)
	base := filepath.Join(r.dir, "xray")
	cfg := filepath.Join(base, "config.json")
	logical := "certificates/material-" + strings.Repeat("a", 24) + "/" + strings.Repeat("b", 24) + ".pem"
	old, err := os.ReadFile(cfg)
	if err != nil {
		t.Fatal(err)
	}
	var node map[string]any
	if json.Unmarshal(old, &node) != nil {
		t.Fatal("invalid fixture")
	}
	node["tlsFixture"] = map[string]any{"certificateFile": xrayReleaseBind + "/" + logical}
	raw, _ := json.Marshal(node)
	file := filepath.Join(base, filepath.FromSlash(logical))
	if os.MkdirAll(filepath.Dir(file), 0700) != nil || writePrivateFile(cfg, raw) != nil ||
		writePrivateFile(file, []byte("example trusted fixture one")) != nil {
		t.Fatal("private TLS fixture failed")
	}
	first, err := r.profileHash()
	if err != nil {
		t.Fatal(err)
	}
	if writePrivateFile(file, []byte("example trusted fixture two")) != nil {
		t.Fatal("could not update fixture cert")
	}
	second, err := r.profileHash()
	if err != nil || first == second {
		t.Fatal("TLS drift omitted from preparation fingerprint")
	}
	node["tlsFixture"] = map[string]any{"certificateFile": "/outside/inaccessible"}
	raw, _ = json.Marshal(node)
	_ = writePrivateFile(cfg, raw)
	if _, err := r.profileHash(); err == nil {
		t.Fatal("unowned TLS reference accepted")
	}
}

func TestXrayReleaseStartupOnlyRecoversExactDurableSwitch(t *testing.T) {
	for _, seam := range []string{"recoverable", "foreign-candidate", "missing-prior", "foreign-prior"} {
		t.Run(seam, func(t *testing.T) {
			d, r, docker, req := xrayReleaseTestRuntime(t)
			ctx := context.Background()
			prepared, status, code := d.prepareXrayRelease(ctx, r, req, xrayReleaseJournal{})
			if status != "prepared" {
				t.Fatalf("prepare: %s", code)
			}
			req.PreparedFingerprint, _ = prepared["prepared_fingerprint"].(string)
			j, err := readXrayReleaseJournal(d.stateDir)
			if err != nil {
				t.Fatal(err)
			}
			oldState, err := readXrayState(d.stateDir)
			if err != nil {
				t.Fatal(err)
			}
			j.Previous, j.Phase, j.Deadline = &oldState, "switching", time.Now().Add(-time.Second).Unix()
			if err = writeXrayReleaseJournal(d.stateDir, j); err != nil {
				t.Fatal(err)
			}
			old := docker.names[xrayChildName]
			delete(docker.names, xrayChildName)
			old.Running = false
			retainedName := xrayRetainedName(req.OperationID)
			if seam != "missing-prior" {
				docker.names[retainedName] = old
			}
			if seam == "foreign-prior" {
				foreign := *old
				foreign.ID = strings.Repeat("b", 64)
				docker.names[retainedName] = &foreign
			}
			caller := req.OperationID
			if seam == "foreign-candidate" {
				caller = "702c7788-03ef-41ed-accd-ab2b2880ebcd"
			}
			current := &xrayReleaseChild{ID: strings.Repeat("a", 64), ImageID: j.CandidateID, Reference: req.Artifact.Image,
				Operation: caller, Generation: req.TargetGeneration, StartedAt: "candidate-before-crash", Running: true}
			docker.names[xrayChildName] = current

			d.recoverInterruptedXrayRelease(ctx, r)
			actual, err := readXrayReleaseJournal(d.stateDir)
			if err != nil || docker.stopped != 0 {
				t.Fatalf("startup replayed activation: %+v %v", actual, err)
			}
			if seam != "recoverable" {
				if actual.Phase != "rollback_unknown" || docker.names[xrayChildName] != current || !current.Running ||
					docker.started != 0 || !d.xrayReleaseMutationFenced() {
					t.Fatal("current child was changed without proof that the prior child could be restored")
				}
				return
			}
			if actual.Phase != "rolled_back" || docker.names[xrayChildName] != old || !old.Running || docker.started != 1 ||
				d.xrayReleaseMutationFenced() {
				t.Fatal("owned prior did not recover after process interruption")
			}
			fields, status, _ := d.observeXrayRelease(ctx, r, req, actual)
			if status != "rolled_back" || fields["applied_generation"] != req.Baseline.Generation ||
				fields["version"] != req.Baseline.ImageVersion || docker.started != 1 {
				t.Fatalf("observation changed or failed to prove the old core: %v", fields)
			}
		})
	}
}

func TestXrayReleaseObserveIsReadOnlyAndProvesExactNeverStartedPrior(t *testing.T) {
	d, r, docker, req := xrayReleaseTestRuntime(t)
	ctx := context.Background()
	prepared, status, code := d.prepareXrayRelease(ctx, r, req, xrayReleaseJournal{})
	if status != "prepared" {
		t.Fatalf("prepare: %s", code)
	}
	req.PreparedFingerprint, _ = prepared["prepared_fingerprint"].(string)
	actual, err := readXrayReleaseJournal(d.stateDir)
	if err != nil {
		t.Fatal(err)
	}
	wire := xrayReleaseTestEnvelope(t, req, "observe")
	if _, err = decodeXrayReleaseEnvelope(wire); err != nil {
		t.Fatal(err)
	}
	fields, status, code := d.observeXrayRelease(ctx, r, req, actual)
	if status != "failed" || code != "xray_release_not_started" || fields["version"] != req.Baseline.ImageVersion ||
		fields["applied_generation"] != req.Baseline.Generation || fields["image"] != testXrayPriorDigest() ||
		docker.stopped != 0 || docker.started != 0 {
		t.Fatalf("could not prove no-stop observation: %v, %s", fields, code)
	}
	deadline := time.Now().Add(time.Minute).Unix()
	req.CommitDeadline = &deadline
	if _, err = decodeXrayReleaseEnvelope(xrayReleaseTestEnvelope(t, req, "observe")); err == nil {
		t.Fatal("read-only observation was accepted with a new deadline")
	}
}

func testXrayPriorDigest() string {
	return "ghcr.io/xtls/xray-core@sha256:" + strings.Repeat("f", 64)
}

func TestXrayReleaseLegacyPriorRejectsAmbiguousOfficialDigest(t *testing.T) {
	exact := testXrayPriorDigest()
	other := "ghcr.io/xtls/xray-core@sha256:" + strings.Repeat("1", 64)
	if _, err := uniqueOfficialXrayPin([]string{exact, other}); err == nil {
		t.Fatal("picked an arbitrary official digest for the prior legacy engine")
	}
	if got, err := uniqueOfficialXrayPin([]string{exact, exact, "invalid"}); err != nil || got != exact {
		t.Fatal("could not prove the single immutable prior registry identity")
	}
}
