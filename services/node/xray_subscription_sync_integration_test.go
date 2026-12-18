//go:build linux

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

const retainedSyncAccount = "12345678-1000-4010-8010-000000000003"

func TestManagedXraySyncRetainsEstablishedLoopbackStream(t *testing.T) {
	binary := os.Getenv("WAYLANE_QA_XRAY_BINARY")
	if binary == "" {
		t.Skip("verified repository-pinned local Xray executable required")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	requirePinnedXraySyncBinary(t, ctx, binary)
	release := make(chan struct{})
	origin := retainedXraySyncOrigin(t, ctx, release)
	serverPort, proxyPort := retainedXraySyncPorts(t)
	root := t.TempDir()
	apiPath := filepath.Join(root, "control.sock")
	before := retainedXraySyncConfig(t, serverPort, origin.Listener.Addr().(*net.TCPAddr).Port, apiPath, syncSubjectA)
	after := retainedXraySyncConfig(t, serverPort, origin.Listener.Addr().(*net.TCPAddr).Port, apiPath, syncSubjectB)
	server := startRetainedXraySyncProcess(t, ctx, binary, root, "server", before, serverPort)
	startRetainedXraySyncProcess(t, ctx, binary, root, "retained-client", retainedXraySyncClient(serverPort, proxyPort), proxyPort)
	stream := openRetainedXraySyncStream(t, ctx, proxyPort, origin.URL)
	defer stream.Close()
	assertXraySyncStreamChunk(t, stream, "before-sync;")
	applyRetainedXraySync(t, ctx, binary, root, "unix:"+apiPath, before, after)
	if err := server.Signal(syscall.Signal(0)); err != nil {
		t.Fatal("original Xray process exited during account-only sync")
	}
	close(release)
	assertXraySyncStreamChunk(t, stream, "after-sync;")
}

func requirePinnedXraySyncBinary(t *testing.T, ctx context.Context, binary string) {
	t.Helper()
	if !filepath.IsAbs(binary) {
		t.Fatal("explicit absolute local Xray executable required")
	}
	version, err := exec.CommandContext(ctx, binary, "version").Output()
	parts := strings.Fields(string(version))
	if err != nil || len(parts) < 2 || parts[0] != "Xray" || parts[1] != xrayDefaultVersion {
		t.Fatal("retained-stream fixture requires the pinned Xray version")
	}
}

func retainedXraySyncOrigin(t *testing.T, ctx context.Context, release <-chan struct{}) *httptest.Server {
	t.Helper()
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "before-sync;")
		if http.NewResponseController(w).Flush() != nil {
			return
		}
		select {
		case <-ctx.Done():
		case <-r.Context().Done():
		case <-release:
			_, _ = io.WriteString(w, "after-sync;")
		}
	}))
	t.Cleanup(origin.Close)
	return origin
}

func retainedXraySyncPorts(t *testing.T) (int, int) {
	t.Helper()
	first, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer first.Close()
	second, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer second.Close()
	return first.Addr().(*net.TCPAddr).Port, second.Addr().(*net.TCPAddr).Port
}

func retainedXraySyncConfig(t *testing.T, port, origin int, socket, changingAccount string) json.RawMessage {
	t.Helper()
	raw := json.RawMessage(fmt.Sprintf(`{"log":{"loglevel":"warning"},"inbounds":[{"tag":"leased","listen":"127.0.0.1","port":%d,"protocol":"vless","settings":{"clients":[%s,%s],"decryption":"none"},"streamSettings":{"network":"tcp","security":"none"}}],"outbounds":[{"tag":"blocked","protocol":"blackhole"},{"tag":"direct","protocol":"freedom","settings":{"finalRules":[{"action":"allow","network":"tcp","ip":["127.0.0.1/32"],"port":"%d"}]}}],"routing":{"rules":[{"type":"field","ip":["127.0.0.1/32"],"port":"%d","outboundTag":"direct"}]}}`,
		port, syncClient(retainedSyncAccount), syncClient(changingAccount), origin, origin))
	injected, err := injectXrayControlAPI(raw, xrayControlSocket)
	var cfg map[string]any
	if err != nil || json.Unmarshal(injected, &cfg) != nil {
		t.Fatal("could not materialize isolated Xray fixture")
	}
	cfg["api"].(map[string]any)["listen"] = socket
	config, err := json.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	return config
}

func retainedXraySyncClient(serverPort, proxyPort int) json.RawMessage {
	return json.RawMessage(fmt.Sprintf(`{"log":{"loglevel":"warning"},"inbounds":[{"listen":"127.0.0.1","port":%d,"protocol":"http","settings":{}}],"outbounds":[{"protocol":"vless","settings":{"vnext":[{"address":"127.0.0.1","port":%d,"users":[{"id":"%s","encryption":"none"}]}]},"streamSettings":{"network":"tcp","security":"none"}}]}`,
		proxyPort, serverPort, retainedSyncAccount))
}

func startRetainedXraySyncProcess(t *testing.T, ctx context.Context, binary, dir, name string, raw json.RawMessage, port int) *os.Process {
	t.Helper()
	file := filepath.Join(dir, name+".json")
	if err := os.WriteFile(file, raw, 0600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(ctx, binary, "run", "-config", file)
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	waitRetainedXraySyncListener(t, port)
	return cmd.Process
}

func waitRetainedXraySyncListener(t *testing.T, port int) {
	t.Helper()
	address := fmt.Sprintf("127.0.0.1:%d", port)
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(40 * time.Millisecond) {
		conn, err := net.DialTimeout("tcp4", address, 100*time.Millisecond)
		if err == nil {
			_ = conn.Close()
			return
		}
	}
	t.Fatal("isolated Xray process was not listening")
}

func openRetainedXraySyncStream(t *testing.T, ctx context.Context, port int, origin string) io.ReadCloser {
	t.Helper()
	proxy := &url.URL{Scheme: "http", Host: fmt.Sprintf("127.0.0.1:%d", port)}
	transport := &http.Transport{Proxy: http.ProxyURL(proxy), DisableKeepAlives: true}
	t.Cleanup(transport.CloseIdleConnections)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, origin, nil)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := (&http.Client{Transport: transport}).Do(req)
	if err != nil {
		t.Fatal("could not establish synthetic VLESS stream")
	}
	if resp.StatusCode != http.StatusOK {
		_ = resp.Body.Close()
		t.Fatalf("synthetic loopback origin returned %d", resp.StatusCode)
	}
	return resp.Body
}

func assertXraySyncStreamChunk(t *testing.T, body io.Reader, expected string) {
	t.Helper()
	raw := make([]byte, len(expected))
	if _, err := io.ReadFull(body, raw); err != nil || string(raw) != expected {
		t.Fatal("existing loopback stream lost its expected chunk")
	}
}

func applyRetainedXraySync(t *testing.T, ctx context.Context, binary, root, target string, before, after json.RawMessage) {
	t.Helper()
	deltas, err := xraySyncManagedDeltas(before, after, []string{"leased"})
	if err != nil {
		t.Fatal(err)
	}
	stage := newXrayLiveStager(root, 2)
	run := retainedXraySyncCLI(binary)
	err = runXrayLiveChange(ctx, func() ([]xrayLiveStep, error) {
		return stageXraySyncDeltas(target, func(kind string, item json.RawMessage) (string, error) {
			staged, err := stage(kind, item)
			return filepath.Join(root, "xray", filepath.Base(staged)), err
		}, deltas)
	}, run, func() error { return nil })
	if err != nil {
		t.Fatal(err)
	}
}

func retainedXraySyncCLI(binary string) xrayLiveCommand {
	return func(ctx context.Context, args ...string) error {
		if len(args) == 0 || (args[0] != "adu" && args[0] != "rmu") {
			return errors.New("fixture refuses all but account-only Xray API operations")
		}
		out, err := exec.CommandContext(ctx, binary, append([]string{"api"}, args...)...).Output()
		if err != nil || !xraySyncUserAcknowledged(args[0], out) {
			return errors.New("real isolated Xray did not confirm the requested account delta")
		}
		return nil
	}
}
