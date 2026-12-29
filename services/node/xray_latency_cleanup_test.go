package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

type probeDocker struct {
	t        *testing.T
	base     string
	fail     bool
	removals int
}

func (d *probeDocker) Run(_ context.Context, args ...string) (string, error) {
	id := strings.Repeat("a", 64)
	if args[0] == "ps" && slices.Contains(args, "label="+latencyLabel+"="+d.base) && slices.Contains(args, "name=^/waylane-"+d.base+"$") {
		return id, nil
	}
	if !slices.Equal(args, []string{"rm", "-f", id}) {
		d.t.Fatalf("unexpected probe cleanup: %v", args)
	}
	d.removals++
	if d.fail {
		return "", errors.New("docker unavailable")
	}
	return "", nil
}

func TestXrayLatencyRecoveryOnlyReapsAbandonedProbes(t *testing.T) {
	root := t.TempDir()
	dir, err := os.MkdirTemp(root, "latency-")
	if err != nil {
		t.Fatal(err)
	}
	config := filepath.Join(dir, "config.json")
	if err := os.WriteFile(config, []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	other := filepath.Join(root, "latency-unrelated")
	if err := os.Mkdir(other, 0700); err != nil {
		t.Fatal(err)
	}
	docker := &probeDocker{t: t, base: filepath.Base(dir), fail: true}
	r := xrayReleaseRuntime{dir: root, command: docker}
	driver := &xrayCoreDriver{}
	driver.latencyMu.Lock()
	driver.reapLatencyProbes(t.Context(), r)
	driver.latencyMu.Unlock()
	if _, err := os.Stat(config); err != nil || docker.removals != 0 {
		t.Fatal("touched active probe")
	}
	driver.reapLatencyProbes(t.Context(), r)
	if _, err := os.Stat(config); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("credentials retained")
	}
	docker.fail = false
	driver.reapLatencyProbes(t.Context(), r)
	if _, err := os.Stat(dir); !errors.Is(err, os.ErrNotExist) || docker.removals != 2 {
		t.Fatal("cleanup not retried")
	}
	if _, err := os.Stat(other); err != nil {
		t.Fatal("unrelated directory removed")
	}
}
