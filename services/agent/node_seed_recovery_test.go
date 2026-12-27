package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const seedRecoveryWrongPin = "ghcr.io/kobaproduction/waylane-node@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

func seedRecoveryRequest(m *manager, ctx context.Context, payload string) *httptest.ResponseRecorder {
	mux := http.NewServeMux()
	m.registerReleaseRoutes(mux, ctx)
	req := httptest.NewRequest(http.MethodPut, "/v1/node/recovery/seed", strings.NewReader(payload))
	resp := httptest.NewRecorder()
	mux.ServeHTTP(resp, req)
	return resp
}

func TestPrivateSeedRecoveryPreservesAgentAndRollsForwardAfterWSS(t *testing.T) {
	dir := t.TempDir()
	fake := &fakeDocker{exists: true, owned: true, running: true, image: testDigest}
	m := &manager{run: fake.Run, stateDir: dir, image: testDigest}
	if err := m.saveRelease(testDigest); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	request := `{"api_version":1,"operation_id":"` + opTestID + `","expected_image":"` + testDigest + `"}`
	for _, invalid := range []string{
		`{"api_version":1,"operation_id":"` + opTestID + `","expected_image":"latest"}`,
		`{"api_version":1,"operation_id":"` + opTestID + `","expected_image":"` + nodeSeed + `"}`,
		strings.Replace(request, `"expected_image":"`, `"extra":1,"expected_image":"`, 1),
		request + `{}`,
	} {
		if got := seedRecoveryRequest(m, ctx, invalid).Code; got == http.StatusAccepted {
			t.Fatalf("unsafe recovery accepted: %s", invalid)
		}
	}
	if fake.has("build") || fake.has("stop") {
		t.Fatal("invalid seed request modified the running container")
	}
	result := seedRecoveryRequest(m, ctx, request)
	if result.Code != http.StatusAccepted {
		t.Fatalf("recovery rejected: status=%d body=%s", result.Code, result.Body.String())
	}
	var job nodeReleaseOperation
	if err := json.Unmarshal(result.Body.Bytes(), &job); err != nil ||
		job.Image != nodeSeed || job.PreviousImage != testDigest {
		t.Fatalf("unexpected recovery operation: %+v %v", job, err)
	}
	pending := awaitRelease(t, m, "awaiting_wss")
	if pending.Status != "running" || m.image != nodeSeed || fake.image != nodeSeed ||
		!fake.has("build") || fake.has("pull") {
		t.Fatalf("Agent did not build/install private Git seed: %+v", pending)
	}
	if _, err := os.Stat(m.releasePath()); !os.IsNotExist(err) {
		t.Fatal("seed recovery must clear the old pinned selection, not the identity volume")
	}
	if got := seedRecoveryRequest(m, ctx, request).Code; got != http.StatusAccepted {
		t.Fatalf("idempotent recovery rejected: %d", got)
	}
	if got := seedRecoveryRequest(m, ctx, strings.Replace(request, testDigest, seedRecoveryWrongPin, 1)).Code; got != http.StatusConflict {
		t.Fatalf("unexpected changed-CAS response %d", got)
	}
	if err := m.completeReleaseReady(ctx, opTestID); err != nil {
		t.Fatal(err)
	}
	completed := awaitRelease(t, m, "succeeded")
	if completed.Phase != "completed" {
		t.Fatalf("seed install did not receive WSS proof: %+v", completed)
	}
	restarted := &manager{stateDir: dir}
	if err := restarted.loadRelease(); err != nil || restarted.image != nodeSeed {
		t.Fatalf("seed selection not durable: %+v %v", restarted, err)
	}
	if err := restarted.loadOperation(); err != nil || restarted.operation.Image != nodeSeed {
		t.Fatalf("seed journal not durable: %+v %v", restarted.operation, err)
	}

	// Once the new seed has authenticated, the ordinary immutable Node
	// release must work without changing or rebuilding the Agent.
	nextID := "0192b532-184f-41bc-9952-78e15b14cc56"
	if _, err := m.startRelease(ctx, nextID, seedRecoveryWrongPin); err != nil {
		t.Fatal(err)
	}
	if next := awaitRelease(t, m, "awaiting_wss"); next.Image != seedRecoveryWrongPin {
		t.Fatalf("ordinary release not staged: %+v", next)
	}
	if err := m.completeReleaseReady(ctx, nextID); err != nil {
		t.Fatal(err)
	}
	awaitRelease(t, m, "succeeded")
	if m.image != seedRecoveryWrongPin || fake.image != seedRecoveryWrongPin {
		t.Fatal("seed bootstrap did not converge to immutable official Node")
	}
	if _, err := os.Stat(m.releasePath()); err != nil {
		t.Fatalf("immutable selection not persisted: %v", err)
	}
}

func TestPrivateSeedRecoveryRollsBackWhenWSSDoesNotConfirm(t *testing.T) {
	dir := t.TempDir()
	fake := &fakeDocker{exists: true, owned: true, running: true, image: testDigest}
	m := &manager{run: fake.Run, stateDir: dir, image: testDigest}
	if err := m.saveRelease(testDigest); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	request := `{"api_version":1,"operation_id":"` + opTestID + `","expected_image":"` + testDigest + `"}`
	if got := seedRecoveryRequest(m, ctx, request).Code; got != http.StatusAccepted {
		t.Fatalf("seed recovery queued: %d", got)
	}
	awaitRelease(t, m, "awaiting_wss")
	cancel()
	// The persisted selection and running image must revert before any
	// rollback report is considered successful.
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		status, _ := m.releaseSnapshot()
		if status.Status == "failed" || status.Status == "rolled_back" {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if m.image != testDigest || fake.image != testDigest {
		t.Fatalf("failed seed recovery lost the previous pin: manager=%q docker=%q", m.image, fake.image)
	}
	selection, err := os.ReadFile(filepath.Join(dir, "node-release.json"))
	if err != nil || !strings.Contains(string(selection), testDigest) {
		t.Fatal("previous pinned Node image was not restored")
	}
}

func TestPrivateSeedRecoveryRejectsWrongSelectedImage(t *testing.T) {
	fake := &fakeDocker{exists: true, owned: true, running: true, image: testDigest}
	m := &manager{run: fake.Run, stateDir: t.TempDir(), image: testDigest}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if _, err := m.startSeedRecovery(ctx, opTestID, seedRecoveryWrongPin); err == nil {
		t.Fatal("stale expected image accepted")
	}
	if fake.has("build") || fake.has("stop") {
		t.Fatal("failed seed recovery CAS interrupted existing Node")
	}
}
