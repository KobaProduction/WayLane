package main

import (
	"bytes"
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

const testDigest = "ghcr.io/kobaproduction/waylane-node@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

type fakeDocker struct {
	calls       [][]string
	exists      bool
	owned       bool
	running     bool
	restarting  bool
	image       string
	imageID     string
	seedImageID string
	fail        string
}

func (f *fakeDocker) Run(_ context.Context, args ...string) (string, error) {
	f.calls = append(f.calls, append([]string(nil), args...))
	if len(args) == 0 {
		return "", errors.New("no args")
	}
	if args[0] == f.fail ||
		(f.fail == "restore-image" && args[0] == "run" && args[len(args)-1] == nodeSeed) {
		return "", errors.New("synthetic Docker failure")
	}
	switch args[0] {
	case "info":
		return `["name=rootless"]`, nil
	case "image":
		if len(args) > 3 && strings.Contains(args[3], ".Id") {
			return f.seedImageID, nil
		}
		return "", nil
	case "pull":
		return "", nil
	case "build":
		if f.seedImageID == "" {
			f.seedImageID = "sha256:seed-image-v1"
		}
		return "", nil
	case "container":
		if !f.exists {
			return "", errors.New("missing")
		}
		if len(args) > 3 && strings.Contains(args[3], "waylane.component") {
			if !f.owned {
				return "unrelated", nil
			}
			return "node", nil
		}
		if len(args) > 3 && strings.Contains(args[3], ".Config.Image") {
			return f.image, nil
		}
		if len(args) > 3 && args[3] == "{{.Image}}" {
			return f.imageID, nil
		}
		if len(args) > 3 && strings.Contains(args[3], ".State.Status") {
			if f.restarting {
				return "restarting", nil
			}
			if f.running {
				return "running", nil
			}
			return "exited", nil
		}
		return "", errors.New("unrecognized Docker inspect request")
	case "run":
		if f.fail == "new-image" && args[len(args)-1] == testDigest {
			return "", errors.New("synthetic replacement startup failure")
		}
		f.exists = true
		f.owned = true
		f.running = true
		f.restarting = false
		f.image = args[len(args)-1]
		f.imageID = f.image
		if f.image == nodeSeed {
			f.imageID = f.seedImageID
		}
		return "synthetic-container-id", nil
	case "stop":
		f.running = false
		f.restarting = false
		return "", nil
	case "rm":
		f.exists = false
		f.running = false
		f.restarting = false
		f.image = ""
		f.imageID = ""
		return "", nil
	}
	return "", nil
}
func (f *fakeDocker) has(head string) bool {
	for _, c := range f.calls {
		if len(c) > 0 && c[0] == head {
			return true
		}
	}
	return false
}

func TestAgentEnrollmentEnvironment(t *testing.T) {
	t.Setenv("NODE_STATE_DIR", "/var/lib/waylane-agent")
	t.Setenv("ROOTLESS_SOCKET", dockerSocket)
	t.Setenv("CONTROL_PANEL_URL", "https://panel.example.invalid")
	for _, tc := range []struct {
		name, discovery, direct string
		wantError               bool
	}{
		{"resume", "", "", false},
		{"discovery", "invitation", "", false},
		{"classic", "", "direct", false},
		{"conflicting credentials", "invitation", "direct", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("DISCOVERY_TOKEN", tc.discovery)
			t.Setenv("NODE_TOKEN", tc.direct)
			m, err := managerFromEnv()
			if (err != nil) != tc.wantError {
				t.Fatalf("unexpected enrollment configuration result: %v", err)
			}
			if err == nil && (m.discoveryToken != tc.discovery || m.nodeToken != tc.direct) {
				t.Fatal("configured credentials changed")
			}
		})
	}
}

func TestEmbeddedRootlessDockerDetachesNetworkForHostContainers(t *testing.T) {
	cmd := rootlessDockerdCommand(context.Background())
	actual := strings.Join(cmd.Args, " ")
	for _, required := range []string{
		"dockerd-entrypoint.sh dockerd", "--host=unix://" + dockerSocket,
		"--storage-driver=vfs", "--tls=false", "--pidfile=/tmp/waylane-dockerd.pid",
	} {
		if !strings.Contains(actual, required) {
			t.Fatalf("missing expected Rootless Docker startup flag %q", required)
		}
	}
	for _, forbidden := range []string{"--net=host", "--bridge=none", "--iptables=false", "--ip-masq=false"} {
		if strings.Contains(actual, forbidden) {
			t.Fatalf("unsupported Docker daemon startup flag %q", forbidden)
		}
	}
	for _, required := range []string{
		"DOCKERD_ROOTLESS_ROOTLESSKIT_NET=slirp4netns",
		"DOCKERD_ROOTLESS_ROOTLESSKIT_FLAGS=--detach-netns",
	} {
		if !strings.Contains(strings.Join(cmd.Env, "\n"), required) {
			t.Fatalf("missing detached network override %q", required)
		}
	}
}

func TestAgentRejectsUnapprovedNodeImage(t *testing.T) {
	for _, v := range []string{"", nodeSeed, "ubuntu:latest", "ghcr.io/kobaproduction/waylane-node:latest",
		"ghcr.io/another/repo@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
		"ghcr.io/kobaproduction/waylane-node@sha256:ABCDEF"} {
		if approvedNodeImage(v) {
			t.Fatalf("mutable/unapproved image accepted: %s", v)
		}
	}
	if !approvedNodeImage(testDigest) {
		t.Fatal("approved immutable digest rejected")
	}
}
func TestAgentReleaseStaysPrivateAndRecovers(t *testing.T) {
	m := &manager{stateDir: t.TempDir()}
	if err := m.loadRelease(); err != nil || m.image != nodeSeed {
		t.Fatal("initial seed not selected", err)
	}
	if err := m.saveRelease(testDigest); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(m.releasePath())
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatal("release not private", err)
	}
	m.image = ""
	if err := m.loadRelease(); err != nil || m.image != testDigest {
		t.Fatal("persistent release mismatch", err)
	}
	if err := m.saveRelease("example:latest"); err == nil {
		t.Fatal("mutable image persisted")
	}
}
func TestStableAgentStartsNodeOnPrivateRootlessDaemon(t *testing.T) {
	docker := &fakeDocker{}
	m := &manager{run: docker.Run, stateDir: t.TempDir(), panelURL: "https://panel.invalid",
		discoveryToken: "wl_disc_synthetic", image: nodeSeed}
	if err := m.ensureNode(context.Background()); err != nil {
		t.Fatal(err)
	}
	if !docker.has("run") || !docker.has("build") {
		t.Fatal("Node seed installation was not built and started")
	}
	if err := m.ensureNode(context.Background()); err != nil {
		t.Fatal(err)
	}
	count := 0
	for _, args := range docker.calls {
		if args[0] != "run" {
			continue
		}
		count++
		joined := strings.Join(args, " ")
		for _, required := range []string{"--network host", "--env-file", "waylane.component=node",
			"/run/user/1000", "waylane-node-seed:bootstrap", "--cap-drop ALL",
			"--user 0:0", "--security-opt no-new-privileges"} {
			if !strings.Contains(joined, required) {
				t.Fatalf("Node lacks expected isolation %q: %s", required, joined)
			}
		}
		if strings.Contains(joined, m.discoveryToken) {
			t.Fatal("Node secret leaked to CLI arguments")
		}
	}
	if count != 1 {
		t.Fatal("running Node replaced on normal Agent restart")
	}
}
func TestAgentNeverDeletesUnownedNodeContainer(t *testing.T) {
	docker := &fakeDocker{exists: true, owned: false, running: true}
	m := &manager{run: docker.Run, stateDir: t.TempDir(), image: nodeSeed}
	if err := m.ensureNode(context.Background()); err == nil {
		t.Fatal("unowned container accepted")
	}
	if docker.has("stop") || docker.has("rm") {
		t.Fatal("unowned container changed")
	}
}
func TestNodeReleaseUpdateDoesNotRestartAgent(t *testing.T) {
	docker := &fakeDocker{exists: true, owned: true, running: true}
	dir := t.TempDir()
	m := &manager{run: docker.Run, stateDir: dir, panelURL: "https://panel.invalid", nodeToken: "wl_node_synthetic", image: nodeSeed}
	if err := m.updateNode(context.Background(), testDigest); err != nil {
		t.Fatal(err)
	}
	if m.image != testDigest {
		t.Fatal("new pinned image not set")
	}
	if !docker.has("pull") || !docker.has("stop") || !docker.has("run") {
		t.Fatal("Node was not replaced independently")
	}
	if _, err := os.Stat(filepath.Join(dir, "node-release.json")); err != nil {
		t.Fatal("desired Node digest not persisted")
	}
}

func TestReleaseSymlinkIsRejected(t *testing.T) {
	dir := t.TempDir()
	real := filepath.Join(dir, "real.json")
	if err := os.WriteFile(real, []byte("{}"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(real, filepath.Join(dir, "node-release.json")); err != nil {
		t.Fatal(err)
	}
	manager := &manager{stateDir: dir}
	if err := manager.loadRelease(); err == nil {
		t.Fatal("symlinked Node release allowed")
	}
}
func TestReleaseWorldReadableFileRejected(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "node-release.json"), []byte("{}"), 0644); err != nil {
		t.Fatal(err)
	}
	manager := &manager{stateDir: dir}
	if err := manager.loadRelease(); err == nil {
		t.Fatal("public Node release allowed")
	}
}

func TestAgentUnixAPIIsPrivateAndVersioned(t *testing.T) {
	dir := t.TempDir()
	fake := &fakeDocker{exists: true, owned: true, running: true}
	mgr := &manager{run: fake.Run, stateDir: dir, panelURL: "https://panel.invalid", nodeToken: "synthetic", image: nodeSeed}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	finished := make(chan error, 1)
	go func() { finished <- mgr.serve(ctx) }()
	socket := filepath.Join(dir, "control", "agent.sock")
	var info os.FileInfo
	for i := 0; i < 100; i++ {
		var err error
		info, err = os.Lstat(socket)
		if err == nil {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if info == nil || info.Mode().Perm() != 0600 {
		t.Fatal("Agent control API socket is not private")
	}
	transport := &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", socket)
	}}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, Timeout: 3 * time.Second}
	res, err := client.Get("http://agent/v1/node")
	if err != nil {
		t.Fatal(err)
	}
	var status map[string]any
	if err = json.NewDecoder(res.Body).Decode(&status); err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if status["api_version"] != float64(1) || status["image"] != nodeSeed {
		t.Fatalf("Agent API mismatch: %+v", status)
	}
	body := []byte("{\"api_version\":1,\"image\":\"mutable:latest\"}")
	req, _ := http.NewRequest(http.MethodPut, "http://agent/v1/node/release", bytes.NewReader(body))
	res, err = client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 400 || fake.has("pull") {
		t.Fatal("unapproved Node image was accepted")
	}
	cancel()
	select {
	case err = <-finished:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("Agent Unix API did not stop")
	}
}

func TestAgentRollsBackWhenNewNodeCannotStart(t *testing.T) {
	fake := &fakeDocker{exists: true, owned: true, running: true, fail: "new-image"}
	m := &manager{run: fake.Run, stateDir: t.TempDir(), panelURL: "https://panel.invalid",
		nodeToken: "synthetic", image: nodeSeed}
	if err := m.updateNode(context.Background(), testDigest); err == nil {
		t.Fatal("failed replacement accepted")
	}
	if m.image != nodeSeed || !fake.running {
		t.Fatal("failed new Node lost running previous release")
	}
	restored := false
	for _, call := range fake.calls {
		if len(call) > 0 && call[0] == "run" && call[len(call)-1] == nodeSeed {
			restored = true
		}
	}
	if !restored {
		t.Fatal("no rollback to pinned previous Node image was attempted")
	}
	if fake.has("build") {
		t.Fatal("rollback must use the cached previous seed offline, not rebuild or pull")
	}
}

func TestDockerCLIUsesWritablePrivateConfigEvenWithReadOnlyHome(t *testing.T) {
	path := t.TempDir()
	docker := filepath.Join(path, "docker")
	content := []byte("#!/bin/sh\necho \"$DOCKER_CONFIG\"\n")
	if err := os.WriteFile(docker, content, 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", path+":"+os.Getenv("PATH"))
	t.Setenv("DOCKER_CONFIG", "/home/rootless/.docker")
	got, err := systemDocker(context.Background(), "info")
	if err != nil {
		t.Fatal(err)
	}
	if got != "/tmp/waylane-docker-cli" {
		t.Fatalf("Docker CLI still writes to readonly home: %q", got)
	}
	info, err := os.Stat(got)
	if err != nil || !info.IsDir() || info.Mode().Perm()&0077 != 0 {
		t.Fatal("Docker CLI config directory not private", err)
	}
}

func TestAgentReconcilesRunningNodeWithPersistedRelease(t *testing.T) {
	fake := &fakeDocker{exists: true, owned: true, running: true, image: testDigest}
	m := &manager{run: fake.Run, stateDir: t.TempDir(), panelURL: "https://panel.invalid",
		nodeToken: "synthetic", image: nodeSeed}
	if err := m.ensureNode(context.Background()); err != nil {
		t.Fatal(err)
	}
	if fake.image != nodeSeed || !fake.running || !fake.has("stop") {
		t.Fatal("Agent left a running child on the wrong release")
	}
	before := len(fake.calls)
	if err := m.ensureNode(context.Background()); err != nil {
		t.Fatal(err)
	}
	for _, call := range fake.calls[before:] {
		if call[0] == "stop" || call[0] == "rm" || call[0] == "run" {
			t.Fatal("already reconciled Node was restarted again")
		}
	}
}

func TestAgentRestoresPreviousReleaseIfPersistenceFails(t *testing.T) {
	fake := &fakeDocker{exists: true, owned: true, running: true, image: nodeSeed}
	dir := t.TempDir()
	// A directory at the persistence destination makes atomic rename fail,
	// without making the fake Docker daemon's command execution fail.
	if err := os.Mkdir(filepath.Join(dir, "node-release.json"), 0700); err != nil {
		t.Fatal(err)
	}
	m := &manager{run: fake.Run, stateDir: dir, panelURL: "https://panel.invalid",
		nodeToken: "synthetic", image: nodeSeed}
	if err := m.updateNode(context.Background(), testDigest); err == nil {
		t.Fatal("unpersisted Node release was accepted")
	}
	if m.image != nodeSeed || fake.image != nodeSeed || !fake.running {
		t.Fatalf("failed persistence left Agent on a mismatched runtime: selected=%s running=%s", m.image, fake.image)
	}
}

func TestAgentFailsClosedIfReleaseRollbackAlsoFails(t *testing.T) {
	fake := &fakeDocker{exists: true, owned: true, running: true, image: nodeSeed, fail: "restore-image"}
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "node-release.json"), 0700); err != nil {
		t.Fatal(err)
	}
	m := &manager{run: fake.Run, stateDir: dir, panelURL: "https://panel.invalid",
		nodeToken: "synthetic", image: nodeSeed}
	err := m.updateNode(context.Background(), testDigest)
	if err == nil || !strings.Contains(err.Error(), "rollback failed") {
		t.Fatalf("failed Node rollback incorrectly reported: %v", err)
	}
	if m.image != nodeSeed || fake.running {
		t.Fatal("failed rollback silently reported a working old release")
	}
}

func TestAgentDoesNotStopNodeIfDesiredImageCannotBeStaged(t *testing.T) {
	fake := &fakeDocker{exists: true, owned: true, running: true, image: nodeSeed, fail: "pull"}
	m := &manager{run: fake.Run, stateDir: t.TempDir(), panelURL: "https://panel.invalid",
		nodeToken: "synthetic", image: testDigest}
	if err := m.ensureNode(context.Background()); err == nil {
		t.Fatal("unavailable desired image was incorrectly accepted")
	}
	if !fake.running || fake.image != nodeSeed || fake.has("stop") || fake.has("rm") {
		t.Fatal("Agent interrupted a running Node before staging its target release")
	}
}

func TestIdempotentReleaseRepairsDriftWithoutRestartingAgent(t *testing.T) {
	fake := &fakeDocker{exists: true, owned: true, running: true, image: nodeSeed}
	dir := t.TempDir()
	m := &manager{run: fake.Run, stateDir: dir, panelURL: "https://panel.invalid",
		nodeToken: "synthetic", image: testDigest}
	if err := m.updateNode(context.Background(), testDigest); err != nil {
		t.Fatal(err)
	}
	if fake.image != testDigest || !fake.running {
		t.Fatal("idempotent Node release did not reconcile a stale child image")
	}
	if _, err := os.Stat(m.releasePath()); !os.IsNotExist(err) {
		t.Fatal("idempotent update unexpectedly modified persisted release file")
	}
}

func TestStableAgentDoesNotImplicitlyReplaceSeedOnRestart(t *testing.T) {
	fake := &fakeDocker{exists: true, owned: true, running: true,
		image: nodeSeed, imageID: "sha256:old-seed", seedImageID: "sha256:current-seed"}
	m := &manager{run: fake.Run, stateDir: t.TempDir(),
		panelURL: "https://panel.invalid", nodeToken: "synthetic", image: nodeSeed}
	if err := m.ensureNode(context.Background()); err != nil {
		t.Fatal(err)
	}
	if fake.imageID != "sha256:old-seed" || fake.has("build") || fake.has("stop") {
		t.Fatal("stable Agent must not implicitly replace a running Node after its own upgrade")
	}
	before := len(fake.calls)
	if err := m.ensureNode(context.Background()); err != nil {
		t.Fatal(err)
	}
	for _, call := range fake.calls[before:] {
		if call[0] == "stop" || call[0] == "rm" || call[0] == "run" {
			t.Fatal("unchanged seed image should not restart the Node")
		}
	}
}

func TestAgentDoesNotAcceptRestartingChildAsRunning(t *testing.T) {
	fake := &fakeDocker{exists: true, owned: true, restarting: true,
		image: nodeSeed, imageID: "sha256:stale", seedImageID: "sha256:current-seed"}
	m := &manager{run: fake.Run, stateDir: t.TempDir(),
		panelURL: "https://panel.invalid", nodeToken: "synthetic", image: nodeSeed}
	if err := m.ensureNode(context.Background()); err != nil {
		t.Fatal(err)
	}
	if !fake.running || fake.restarting || fake.imageID != fake.seedImageID || !fake.has("rm") {
		t.Fatal("Agent accepted a restarting child as healthy")
	}
	forced := false
	for _, args := range fake.calls {
		if len(args) == 3 && args[0] == "rm" && args[1] == "-f" && args[2] == nodeContainer {
			forced = true
		}
	}
	if !forced {
		t.Fatal("restarting child was not removed with Docker's required force flag")
	}
}

func TestAgentDoesNotForwardObsoleteFeatureFlags(t *testing.T) {
	for _, key := range []string{"DEV_ALLOW_HTTP", "AWG_EXPERIMENTAL_DEV", "WAYLANE_XRAY_STATS_READONLY"} {
		t.Setenv(key, "true")
	}
	docker := &fakeDocker{}
	checked := false
	m := &manager{stateDir: t.TempDir(), panelURL: "https://test.invalid", image: nodeSeed}
	m.run = func(ctx context.Context, args ...string) (string, error) {
		if len(args) > 0 && args[0] == "run" {
			for i := 0; i+1 < len(args); i++ {
				if args[i] == "--env-file" {
					file, err := os.ReadFile(args[i+1])
					if err != nil {
						return "", err
					}
					checked = true
					for _, key := range []string{"DEV_ALLOW_HTTP", "AWG_EXPERIMENTAL_DEV", "WAYLANE_XRAY_STATS_READONLY"} {
						if strings.Contains(string(file), key+"=") || strings.Contains(strings.Join(args, " "), key+"=") {
							t.Fatal("obsolete feature flag forwarded: " + key)
						}
					}
				}
			}
		}
		return docker.Run(ctx, args...)
	}
	if err := m.startNode(context.Background(), nodeSeed); err != nil {
		t.Fatal(err)
	}
	if !checked {
		t.Fatal("private Node environment was not inspected")
	}
}
