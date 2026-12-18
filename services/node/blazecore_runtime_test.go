package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

type testBlazeDocker struct {
	commands                              [][]string
	exists, running                       bool
	label, image, version, runningVersion string
	generation                            int
	preflightErr, pullErr                 error
}

func (d *testBlazeDocker) Run(_ context.Context, args ...string) (string, error) {
	d.commands = append(d.commands, append([]string(nil), args...))
	switch args[0] {
	case "ps":
		if d.exists {
			return blazeChildName, nil
		}
		return "", nil
	case "inspect":
		if !d.exists {
			return "", errors.New("missing")
		}
		return fmt.Sprintf("%s|%s|%d|%s|%t", strings.Repeat("c", 64), d.label, d.generation, d.image, d.running), nil
	case "pull":
		return "", d.pullErr
	case "run":
		if args[1] == "--rm" {
			if flag := args[len(args)-1]; flag == "--version" || flag == "-V" {
				return d.version, nil
			}
			return "", d.preflightErr
		}
		if args[1] != "-d" {
			return "", errors.New("unexpected run")
		}
		d.exists = true
		d.running = true
		d.label = blazeCoreID
		for i, arg := range args {
			if strings.HasPrefix(arg, "waylane.core.generation=") {
				d.generation, _ = strconv.Atoi(strings.TrimPrefix(arg, "waylane.core.generation="))
			}
			if blazeManagedImage(arg) && i > 0 {
				d.image = arg
			}
		}
		return strings.Repeat("c", 64), nil
	case "exec":
		if len(args) != 4 || !d.exists || !d.running || args[1] != strings.Repeat("c", 64) ||
			args[2] != blazeExecutable || args[3] != "-V" {
			return "", errors.New("official version probe must target immutable owned ID")
		}
		return d.runningVersion, nil
	case "stop":
		if args[len(args)-1] != strings.Repeat("c", 64) {
			return "", errors.New("must stop immutable owned ID")
		}
		d.running = false
		return "", nil
	case "rm":
		if args[len(args)-1] != strings.Repeat("c", 64) {
			return "", errors.New("must remove immutable owned ID")
		}
		d.exists = false
		d.running = false
		return "", nil
	default:
		return "", errors.New("unexpected Docker command")
	}
}

func TestBlazeCoreVersionedReleasesRequireOfficialImmutableImage(t *testing.T) {
	nightly := blazeTestImage()
	for _, version := range []string{"BlazeCore 0.3.7+g7eee57e668fb", "BlazeCore 0.3.7"} {
		if !blazeVersionMatches(nightly, version) {
			t.Fatalf("published version rejected: %s", version)
		}
	}
	for _, version := range []string{"BlazeCore 0.1", "BlazeCore future", "BlazeCore 0.3.7-beta", "other 0.3.7"} {
		if blazeVersionMatches(nightly, version) {
			t.Fatalf("invalid release version accepted: %s", version)
		}
	}
	if !blazeVersionMatches(blazeStableImage, blazeStableVersion) ||
		blazeVersionMatches(blazeStableImage, "BlazeCore 0.3.7+g7eee57e668fb") ||
		blazeVersionMatches("ghcr.io/arthurkoba/blazecore:latest", "BlazeCore 0.3.7") {
		t.Fatal("official digest or Stable identity not enforced")
	}
	if blazeConfigForImage(nightly) != blazeManagedConfigJSON {
		t.Fatal("nightly lost local management and admission")
	}
}

func TestBlazeCorePrivateRuntimeLifecycle(t *testing.T) {
	if !blazeDriverSupported() {
		t.Skip("Linux amd64 pilot")
	}
	dir := privateBlazeTestState(t)
	docker := &testBlazeDocker{version: "BlazeCore 0.3.7+g7eee57e668fb"}
	var probePath string
	r := &blazeChildRuntime{runner: docker, stateDir: dir, probe: func(_ context.Context, path string) error { probePath = path; return nil }, managementReady: func(context.Context, string) error { return nil }}
	if err := r.Start(context.Background(), 1, blazeTestImage()); err != nil {
		t.Fatal(err)
	}
	base := filepath.Join(dir, "blazecore", "g-1")
	data, err := os.ReadFile(filepath.Join(base, "config", "config.json"))
	if err != nil || !bytes.Contains(data, []byte(`"management_api":true`)) {
		t.Fatal("managed config was not staged", err)
	}
	if secret, err := os.Stat(filepath.Join(base, "admin-token")); err != nil || secret.Mode().Perm() != 0600 {
		t.Fatal("private management token is not protected", err)
	}
	if probePath != filepath.Join(base, "run", "proxy.sock") {
		t.Fatal("readiness used wrong generation socket")
	}
	var launches int
	for _, args := range docker.commands {
		joined := strings.Join(args, " ")
		for _, bad := range []string{"--privileged", "--publish", "--device", "/var/run/docker.sock"} {
			if strings.Contains(joined, bad) {
				t.Fatalf("unsafe Docker option %s", bad)
			}
		}
		if args[0] == "run" && args[1] == "-d" {
			launches++
			for _, required := range []string{"--network host", "--cap-drop ALL", "--read-only", "--security-opt no-new-privileges", "--restart on-failure:3", "--no-reload", "--user 0:0", blazeTestImage()} {
				if !strings.Contains(joined, required) {
					t.Fatalf("missing runtime invariant %s", required)
				}
			}
		}
	}
	if launches != 1 {
		t.Fatal("unexpected launch count")
	}
	if err = r.Healthy(context.Background(), 1, blazeTestImage()); err != nil {
		t.Fatal(err)
	}
	if r.Healthy(context.Background(), 2, blazeTestImage()) == nil {
		t.Fatal("stale child acknowledged another generation")
	}
	if err = r.Stop(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err = r.Stopped(context.Background()); err != nil {
		t.Fatal(err)
	}
}

func TestBlazeCoreRuntimeRefusesForeignChildAndPreflightFailure(t *testing.T) {
	if !blazeDriverSupported() {
		t.Skip("Linux amd64 pilot")
	}
	docker := &testBlazeDocker{exists: true, running: true, label: "xray/default", image: blazeTestImage(), generation: 1}
	r := &blazeChildRuntime{runner: docker, stateDir: privateBlazeTestState(t), probe: func(context.Context, string) error { return nil }}
	if r.Start(context.Background(), 2, blazeTestImage()) == nil || r.Stop(context.Background()) == nil {
		t.Fatal("foreign child accepted")
	}
	for _, cmd := range docker.commands {
		if cmd[0] != "ps" && cmd[0] != "inspect" {
			t.Fatal("foreign child mutation attempted")
		}
	}
	docker = &testBlazeDocker{version: "BlazeCore 0.1", preflightErr: errors.New("bad config")}
	r.runner = docker
	if r.Start(context.Background(), 2, blazeTestImage()) == nil {
		t.Fatal("bad preflight accepted")
	}
	for _, cmd := range docker.commands {
		if cmd[0] == "run" && cmd[1] == "-d" {
			t.Fatal("failed preflight launched runtime")
		}
	}
	docker = &testBlazeDocker{version: "BlazeCore 0.1"}
	r.runner = docker
	if r.Start(context.Background(), 3, blazeTestImage()) == nil {
		t.Fatal("unversioned image accepted")
	}
}

func TestBlazeCoreReadinessRequiresRealSOCKSHandshake(t *testing.T) {
	dir, err := os.MkdirTemp("", "blaze-sock-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "proxy.sock")
	server, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	done := make(chan error, 1)
	go func() {
		c, e := server.Accept()
		if e != nil {
			done <- e
			return
		}
		defer c.Close()
		_ = c.SetDeadline(time.Now().Add(time.Second))
		var greeting [3]byte
		_, e = io.ReadFull(c, greeting[:])
		if e != nil {
			done <- e
			return
		}
		if greeting != [3]byte{5, 1, 0} {
			done <- errors.New("invalid SOCKS greeting")
			return
		}
		_, e = c.Write([]byte{5, 0})
		done <- e
	}()
	if err = blazeProbeSOCKS(context.Background(), path); err != nil {
		t.Fatal(err)
	}
	if err = <-done; err != nil {
		t.Fatal(err)
	}
	if err = server.Close(); err != nil {
		t.Fatal(err)
	}
	if blazeProbeSOCKS(context.Background(), path) == nil {
		t.Fatal("stale socket accepted")
	}
}
