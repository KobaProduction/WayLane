package main

import (
	"context"
	"errors"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"time"
)

const latencyLabel = "waylane.xray.latency"

var latencyDirectory = regexp.MustCompile("^latency-[0-9]+$")

// Only touch a probe whose private state directory, Docker label and exact
// name agree. Keep the directory for retry if the engine is unavailable.
func (r xrayReleaseRuntime) removeLatencyProbe(ctx context.Context, dir string) error {
	base := filepath.Base(dir)
	if !latencyDirectory.MatchString(base) || filepath.Dir(dir) != filepath.Clean(r.dir) {
		return errXrayReleaseRuntime
	}
	if err := os.Remove(filepath.Join(dir, "config.json")); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	id, err := r.docker(ctx, 3*time.Second, "ps", "-aq", "--no-trunc",
		"--filter", "name=^/waylane-"+base+"$", "--filter", "label="+latencyLabel+"="+base)
	if err != nil {
		return err
	}
	if id != "" {
		if !blazeDockerID.MatchString(id) {
			return errXrayReleaseRuntime
		}
		if _, err := r.docker(ctx, 4*time.Second, "rm", "-f", id); err != nil {
			return err
		}
	}
	return os.RemoveAll(dir)
}

func (d *xrayCoreDriver) reapLatencyProbes(ctx context.Context, r xrayReleaseRuntime) {
	if !d.latencyMu.TryLock() {
		return
	}
	defer d.latencyMu.Unlock()
	entries, err := os.ReadDir(r.dir)
	if err != nil {
		return
	}
	for _, entry := range entries {
		if ctx.Err() != nil {
			return
		}
		if entry.IsDir() && latencyDirectory.MatchString(entry.Name()) {
			if err := r.removeLatencyProbe(ctx, filepath.Join(r.dir, entry.Name())); err != nil {
				log.Print("Xray probe cleanup pending, retrying on the next pass")
			}
		}
	}
}

func (d *xrayCoreDriver) watchLatencyProbes(ctx context.Context, r xrayReleaseRuntime) {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		d.reapLatencyProbes(ctx, r)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
