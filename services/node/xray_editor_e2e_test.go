//go:build linux && amd64

package main

// Opt-in native Xray acceptance. Only container transport is replaced, never
// the production xrayCoreDriver, TLS verifier, Protobuf dispatch or receipts.
import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/gorilla/websocket"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func xrayFixturePort(t *testing.T, name string) int {
	t.Helper()
	p, e := strconv.Atoi(os.Getenv(name))
	if e != nil || p < 1024 || p > 65535 {
		t.Fatal("invalid fixture port", name)
	}
	return p
}

func xrayFixtureProbe(ctx context.Context, proxy int, origin string, nonce string) bool {
	endpoint := &url.URL{Scheme: "http", Host: fmt.Sprintf("127.0.0.1:%d", proxy)}
	transport := &http.Transport{Proxy: http.ProxyURL(endpoint), DisableKeepAlives: true}
	defer transport.CloseIdleConnections()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, origin, nil)
	if err != nil {
		return false
	}
	resp, err := (&http.Client{Transport: transport, Timeout: 900 * time.Millisecond}).Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 256))
	return err == nil && resp.StatusCode == http.StatusOK && string(body) == nonce
}

func TestXrayEditorNativeReceipt(t *testing.T) {
	base := os.Getenv("WL_XRAY_FIXTURE_DIR")
	if base == "" {
		t.Skip("explicit isolated native Xray editor harness required")
	}
	netifs, err := net.Interfaces()
	if err != nil || len(netifs) != 1 || netifs[0].Name != "lo" {
		t.Fatal("loopback-only network namespace required")
	}
	uid, err := os.ReadFile("/proc/self/uid_map")
	parts := strings.Fields(string(uid))
	if err != nil || len(parts) != 3 || parts[0] != "0" || parts[1] == "0" || parts[2] != "1" {
		t.Fatal("refusing host namespace")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	defer cancel()
	portA, portB := xrayFixturePort(t, "WL_XRAY_PORT_A"), xrayFixturePort(t, "WL_XRAY_PORT_B")
	if portA == portB {
		t.Fatal("distinct generation ports required")
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:"+os.Getenv("WL_XRAY_ORIGIN_PORT"))
	if err != nil {
		t.Fatal(err)
	}
	nonce := os.Getenv("WL_XRAY_NONCE")
	if len(nonce) < 20 {
		t.Fatal("fixture nonce required")
	}
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/proof" {
			http.NotFound(w, r)
			return
		}
		_, _ = io.WriteString(w, nonce)
	})}
	go func() { _ = server.Serve(listener) }()
	defer server.Close()
	cert, err := os.ReadFile(filepath.Join(base, "ca.pem"))
	pool := x509.NewCertPool()
	if err != nil || !pool.AppendCertsFromPEM(cert) {
		t.Fatal("fixture trust anchor unavailable")
	}
	dialer := &websocket.Dialer{Subprotocols: []string{"waylane.pb.v1"}, HandshakeTimeout: 5 * time.Second,
		TLSClientConfig: &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12},
		NetDialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			if network != "tcp" || addr != "127.0.0.1:443" {
				return nil, errors.New("only fixture WSS allowed")
			}
			return (&net.Dialer{}).DialContext(ctx, "unix", filepath.Join(base, "panel.sock"))
		},
	}
	id := identity{UUID: os.Getenv("WL_XRAY_NODE"), Secret: os.Getenv("WL_XRAY_TOKEN")}
	stream, err := wsControlConnectWithDialer(ctx, "https://127.0.0.1", id, dialer)
	if err != nil {
		t.Fatal("isolated WSS:", err)
	}
	nodeState := filepath.Join(base, "node")
	driver := &xrayCoreDriver{socket: "/run/user/1000/docker.sock", stateDir: nodeState}
	control := make(chan error, 1)
	go func() {
		control <- runControlStreamDrivers(ctx, stream, id, nodeState, map[string]coreDriver{"xray/default": driver})
	}()
	defer stream.Close()
	ticker := time.NewTicker(160 * time.Millisecond)
	defer ticker.Stop()
	saved := 0
	for {
		select {
		case err := <-control:
			t.Fatal("Control ended before acceptance", err)
		case <-ctx.Done():
			t.Fatal("Timed out", ctx.Err())
		case <-ticker.C:
			if _, err := os.Stat(filepath.Join(base, "stop")); err == nil {
				if saved != 2 {
					t.Fatal("missing traffic proof generation 2")
				}
				cancel()
				_ = stream.Close()
				<-control
				return
			}
			state, err := readXrayState(nodeState)
			if err != nil || state.Generation <= saved {
				continue
			}
			if state.Status != "running" || state.Generation != saved+1 {
				t.Fatal("Actual Node rejected the desired generation", state.Generation, state.Status, state.Error)
			}
			address := "http://" + listener.Addr().String() + "/proof"
			a := xrayFixtureProbe(ctx, portA, address, nonce)
			b := xrayFixtureProbe(ctx, portB, address, nonce)
			if (state.Generation == 1 && (!a || b)) || (state.Generation == 2 && (a || !b)) {
				t.Fatal("loopback payload not bound to expected generation", state.Generation, a, b)
			}
			var cfg struct {
				Inbounds []struct {
					Port int `json:"port"`
				} `json:"inbounds"`
			}
			if err := json.Unmarshal(state.Config, &cfg); err != nil || len(cfg.Inbounds) != 1 {
				t.Fatal("saved runtime state invalid")
			}
			evidence, _ := json.Marshal(map[string]any{"generation": state.Generation, "a": a, "b": b, "config_port": cfg.Inbounds[0].Port})
			if err := writePrivateFile(filepath.Join(base, "traffic-"+strconv.Itoa(state.Generation)+".json"), evidence); err != nil {
				t.Fatal(err)
			}
			saved = state.Generation
		}
	}
}
