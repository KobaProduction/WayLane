package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"
)

func TestPrepareBlazeDoesNotTouchServingChild(t *testing.T) {
	for _, fail := range []string{"", "pull", "version", "config"} {
		t.Run("failure-"+fail, func(t *testing.T) {
			r, docker := testBlazeOfficialRuntime(t)
			docker.exists, docker.running, docker.generation = true, true, 7
			docker.image = "serving"
			switch fail {
			case "pull":
				docker.pullErr = errors.New("offline")
			case "version":
				docker.version = "wrong"
			case "config":
				docker.preflightErr = errors.New("rejected")
			}
			a := prepareArtifact{Image: testBlazeOfficialImage(), Version: "0.33"}
			raw, _ := json.Marshal(a)
			result := map[string]any{}
			err := prepareCore(t.Context(), &blazeCoreDriver{engine: r}, raw, result)
			if (err == nil) != (fail == "") || docker.generation != 7 || docker.image != "serving" || !docker.running {
				t.Fatalf("unexpected preparation result %v", err)
			}
			if err == nil && (result["image"] != a.Image || result["version"] != a.Version) {
				t.Fatal("missing verified identity")
			}
			for _, args := range docker.commands {
				if args[0] == "stop" || args[0] == "rm" || args[0] == "restart" || args[0] == "run" && !strings.Contains(strings.Join(args, " "), "--network none") {
					t.Fatalf("serving runtime touched: %v", args)
				}
			}
			assertNoStagingFiles(t, r.stateDir)
		})
	}
}

func assertNoStagingFiles(t *testing.T, dir string) {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".stage-") {
			t.Fatal("stale staging directory")
		}
	}
}

type stagingDocker struct {
	t      *testing.T
	image  string
	tested bool
}

func (d *stagingDocker) Run(_ context.Context, args ...string) (string, error) {
	switch args[0] {
	case "image":
		return "linux|amd64|sha256:" + strings.Repeat("a", 64) + "|" + d.image, nil
	case "run":
		cmd := strings.Join(args, " ")
		if !strings.Contains(cmd, "--network none") || !strings.Contains(cmd, "--pull never") {
			d.t.Fatal("unsafe check")
		}
		if strings.HasSuffix(cmd, " version") {
			return "Xray 26.10.31", nil
		}
		d.tested = strings.Contains(cmd, "run -test -config")
		return "", nil
	default:
		d.t.Fatalf("unexpected action on a cached image %s", args[0])
		return "", errCoreCommand
	}
}

func TestPrepareXrayChecksCachedImageOffline(t *testing.T) {
	a := prepareArtifact{Image: "ghcr.io/xtls/xray-core@sha256:" + strings.Repeat("b", 64), Version: "26.10.31"}
	var cache bootstrapCache
	fake := &stagingDocker{t: t, image: a.Image}
	r := xrayReleaseRuntime{command: fake, dir: t.TempDir()}
	if err := r.prepareXray(t.Context(), a, &cache); err != nil || !fake.tested {
		t.Fatalf("bootstrap not checked %v", err)
	}
	assertNoStagingFiles(t, r.dir)
	if cache.take(a.Image, "26.10.30") != nil {
		t.Fatal("wrong version consumed preflight")
	}
	checked := cache.take(a.Image, a.Version)
	if checked == nil || cache.take(a.Image, a.Version) != nil {
		t.Fatal("preflight must be single-use and version bound")
	}
	ctx := context.WithValue(t.Context(), xrayBootstrapKey{}, checked)
	desired := xrayDesired{Action: "deploy", ImageVersion: a.Version}
	if err := checkXrayCandidate(ctx, "offline", r.dir, a.Image, desired, checked.config); err != nil {
		t.Fatal("prepared startup repeated network or preflight", err)
	}
	if err := checkXrayCandidate(ctx, "offline", r.dir, a.Image, desired, []byte("altered")); err == nil {
		t.Fatal("different config trusted")
	}
	a.Version = "26.10.30"
	if r.prepareXray(t.Context(), a, &cache) == nil {
		t.Fatal("wrong version allowed")
	}
	a.Image = "ghcr.io/xtls/xray-core:latest"
	if r.prepareXray(t.Context(), a, &cache) == nil {
		t.Fatal("mutable reference allowed")
	}
}

func TestPreparedBlazeLaunchReusesExactVerifiedBootstrap(t *testing.T) {
	r, docker := testBlazeOfficialRuntime(t)
	a := prepareArtifact{Image: testBlazeOfficialImage(), Version: "0.33"}
	if err := r.prepareBlaze(t.Context(), a); err != nil {
		t.Fatal(err)
	}
	docker.commands = nil
	docker.pullErr = errors.New("registry offline")
	docker.preflightErr = errors.New("preflight must not run twice")
	if _, err := r.StartOfficial(t.Context(), 8, a.Image, a.Version); err != nil {
		t.Fatal(err)
	}
	for _, args := range docker.commands {
		if args[0] == "pull" || (args[0] == "run" && args[1] == "--rm") {
			t.Fatal("repeated preparation after cutover")
		}
	}
}

func TestRejectInvalidSelectedProfileBeforeCutover(t *testing.T) {
	r, docker := testBlazeOfficialRuntime(t)
	docker.exists, docker.running, docker.generation = true, true, 7
	a := prepareArtifact{Image: testBlazeOfficialImage(), Version: "0.33", Profile: map[string]any{"revision": 1}}
	if r.prepareBlaze(t.Context(), a) == nil || r.prepared.take(a.Image, a.Version) != nil || !docker.running || docker.generation != 7 {
		t.Fatal("invalid selected profile must not stage or change the serving child")
	}
	assertNoStagingFiles(t, r.stateDir)
	a = prepareArtifact{Image: "ghcr.io/xtls/xray-core@sha256:" + strings.Repeat("b", 64), Version: "26.10.31", Config: json.RawMessage("{}")}
	fake := &stagingDocker{t: t, image: a.Image}
	x := xrayReleaseRuntime{command: fake, dir: t.TempDir()}
	var cache bootstrapCache
	if x.prepareXray(t.Context(), a, &cache) == nil || cache.take(a.Image, a.Version) != nil {
		t.Fatal("invalid selected Xray configuration passed staging")
	}
	assertNoStagingFiles(t, x.dir)
}
