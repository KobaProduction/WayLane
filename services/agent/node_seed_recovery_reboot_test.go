package main

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestInterruptedSeedRecoverySelectsPreviousPinnedNode(t *testing.T) {
	dir := t.TempDir()
	m := &manager{stateDir: dir, image: nodeSeed, operation: &nodeReleaseOperation{
		APIVersion: 1, OperationID: opTestID, Image: nodeSeed,
		PreviousImage: testDigest, Status: "running", Phase: "awaiting_wss",
		Progress: 85, StartedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC(),
	}}
	if err := m.saveOperationLocked(); err != nil {
		t.Fatal(err)
	}
	// The Agent had selected the built seed, but crashed before a fresh WSS.
	if _, err := os.Stat(m.releasePath()); !os.IsNotExist(err) {
		t.Fatal("seed selection must not persist an OCI pin")
	}
	restart := &manager{stateDir: dir}
	if err := restart.loadRelease(); err != nil {
		t.Fatal(err)
	}
	if err := restart.loadOperation(); err != nil {
		t.Fatal(err)
	}
	if err := restart.reconcileInterruptedRelease(); err != nil {
		t.Fatal(err)
	}
	if restart.image != testDigest || restart.operation.Phase != "rollback" {
		t.Fatalf("interrupted seed recovery did not restore old image: %+v", restart)
	}
	info, err := os.Stat(filepath.Join(dir, "node-release.json"))
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatal("the previous pin was not durably restored as private state")
	}
}

func TestSeedRecoveryCannotReplaceUntrustedContainer(t *testing.T) {
	fake := &fakeDocker{exists: true, owned: false, running: true, image: testDigest}
	m := &manager{run: fake.Run, stateDir: t.TempDir(), image: testDigest}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if _, err := m.startSeedRecovery(ctx, opTestID, testDigest); err != nil {
		t.Fatal(err)
	}
	status := awaitRelease(t, m, "rollback_verify")
	if status.Status != "running" || fake.image != testDigest || fake.has("stop") || fake.has("rm") {
		t.Fatalf("unowned Node was changed: %+v", status)
	}
	cancel()
	awaitRelease(t, m, "failed")
}
