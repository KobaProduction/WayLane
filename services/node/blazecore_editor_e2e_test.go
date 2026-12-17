//go:build linux && amd64

package main

// Test-only adapter for the browser acceptance fixture. The shipped Node still
// requires an approved immutable OCI image, the owned rootless Docker child,
// and the standard TLS trust store.
import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/netip"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

type editorWorkspaceEngine struct {
	ctx        context.Context
	binary     string
	state      string
	generation int
	image      string
	management blazeManagement
	baseline   map[string]any
	cancel     context.CancelFunc
	done       chan struct{}
}

func (e *editorWorkspaceEngine) Start(ctx context.Context, generation int, image string) error {
	if e.done != nil || image != blazeStableImage {
		return errors.New("unexpected fixture generation or desired image")
	}
	state, err := blazePrivateDir(e.state)
	if err != nil {
		return err
	}
	base := filepath.Join(state, "g-"+strconv.Itoa(generation))
	config := filepath.Join(base, "config")
	if err = os.MkdirAll(config, 0700); err != nil {
		return err
	}
	if err = os.Mkdir(blazeContainerSocketDir, 0700); err != nil {
		return errors.New("isolated process socket directory must be new")
	}
	secret, err := newBlazeSecret()
	if err != nil {
		return err
	}
	// This injected executable is the digest-pinned modern test binary.
	raw, err := blazeManagedDocumentConfig(blazeContainerSocketDir, secret)
	if err != nil {
		return err
	}
	if err = json.Unmarshal(raw, &e.baseline); err != nil {
		return err
	}
	path := filepath.Join(config, "config.json")
	if err = writeBlazePrivate(path, raw); err != nil {
		return err
	}
	child, cancel := context.WithCancel(e.ctx)
	proc := exec.CommandContext(child, e.binary, "-t", "1", "--no-reload", path)
	proc.SysProcAttr = &syscall.SysProcAttr{Pdeathsig: syscall.SIGKILL}
	if err = proc.Start(); err != nil {
		cancel()
		return err
	}
	e.cancel = cancel
	e.done = make(chan struct{})
	done := e.done
	go func() {
		_ = proc.Wait()
		close(done)
	}()
	e.generation, e.image = generation, image
	e.management = blazeManagement{socket: filepath.Join(blazeContainerSocketDir, "admin.sock"), secret: secret}
	ready, release := context.WithTimeout(ctx, 10*time.Second)
	defer release()
	tick := time.NewTicker(50 * time.Millisecond)
	defer tick.Stop()
	for {
		if e.Healthy(ready, generation, image) == nil {
			return nil
		}
		select {
		case <-tick.C:
		case <-ready.Done():
			return errors.New("workspace core management not ready")
		case <-done:
			return errors.New("workspace core exited before readiness")
		}
	}
}

func (e *editorWorkspaceEngine) Healthy(ctx context.Context, generation int, image string) error {
	if _, err := e.Management(ctx, generation, image); err != nil {
		return err
	}
	_, err := e.management.Runtime(ctx)
	return err
}

func (e *editorWorkspaceEngine) Management(_ context.Context, generation int, image string) (blazeManagement, error) {
	if e.done == nil || generation != e.generation || image != e.image {
		return blazeManagement{}, errors.New("fixture core identity mismatch")
	}
	select {
	case <-e.done:
		return blazeManagement{}, errors.New("fixture core is stopped")
	default:
		return e.management, nil
	}
}

func (e *editorWorkspaceEngine) Stop(ctx context.Context) error {
	if e.cancel != nil {
		e.cancel()
	}
	if e.done == nil {
		return nil
	}
	select {
	case <-e.done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (e *editorWorkspaceEngine) Stopped(context.Context) error {
	if e.done != nil {
		select {
		case <-e.done:
		default:
			return errors.New("fixture core still running")
		}
	}
	return nil
}

// The fixture can round-trip one exact synthetic scalar, not arbitrary runtime settings.
func fixtureReloadGrace(baseline, candidate any) bool {
	if reflect.DeepEqual(baseline, candidate) {
		return true
	}
	actual, ok := candidate.(map[string]any)
	if !ok {
		return false
	}
	expected := make(map[string]any)
	for key, value := range nativeMap(baseline) {
		expected[key] = value
	}
	if reflect.DeepEqual(expected, actual) {
		return true
	}
	expected["reload_grace_secs"] = float64(7)
	return reflect.DeepEqual(expected, actual)
}

func (e *editorWorkspaceEngine) CheckProfile(ctx context.Context, generation int, image string) error {
	if _, err := e.Management(ctx, generation, image); err != nil {
		return err
	}
	path := filepath.Join(e.state, "blazecore", "g-"+strconv.Itoa(generation), "config", "candidate.json")
	raw, err := readBlazePrivateFile(path, 192000)
	if err != nil {
		return err
	}
	var candidate map[string]any
	if err = json.Unmarshal(raw, &candidate); err != nil {
		return err
	}
	// Permit only local direct proxies and their routing. Never let the browser
	// fixture create a public socket, resolve managed DNS or instantiate a tunnel.
	for section, content := range candidate {
		switch section {
		case "inbounds", "routing":
		case "settings":
			if !fixtureReloadGrace(e.baseline[section], content) {
				return errors.New("fixture permits only its synthetic reload grace")
			}
		case "outbounds":
			for _, row := range nativeMap(content) {
				if nativeString(nativeMap(nativeMap(row)["protocol"])["type"]) != "direct" {
					return errors.New("fixture permits direct outbounds only")
				}
			}
		default:
			if !reflect.DeepEqual(content, e.baseline[section]) && len(nativeMap(content)) != 0 {
				return errors.New("fixture forbids extra core resources")
			}
		}
	}
	for name, row := range nativeMap(candidate["inbounds"]) {
		if existing := nativeMap(e.baseline["inbounds"])[name]; existing != nil && reflect.DeepEqual(existing, row) {
			continue
		}
		inbound := nativeMap(row)
		parsed, err := netip.ParseAddrPort(nativeString(inbound["listen"]))
		protocol := nativeMap(inbound["protocol"])
		kind := nativeString(protocol["type"])
		if err != nil || !parsed.Addr().Unmap().IsLoopback() || parsed.Port() < 1024 ||
			(kind != "socks" && kind != "mixed" && kind != "http") || protocol["udp_enabled"] == true ||
			nativeString(protocol["username"]) == "" || nativeString(protocol["password"]) == "" {
			return errors.New("fixture listener must be an authenticated local proxy")
		}
	}
	check, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	return exec.CommandContext(check, e.binary, "check", "--config", path).Run()
}

func TestBlazeEditorWorkspaceE2E(t *testing.T) {
	panel := os.Getenv("WAYLANE_EDITOR_E2E_PANEL")
	if panel == "" {
		t.Skip("explicit isolated editor browser fixture required")
	}
	p, parseErr := url.Parse(panel)
	if parseErr != nil || p.Hostname() != "127.0.0.1" || p.Port() == "" {
		t.Fatal("only a loopback HTTPS test Panel is permitted")
	}
	// Require the unshare launcher. Do not write to the real host /run, even
	// if the caller runs as the actual root user.
	mapping, err := os.ReadFile("/proc/self/uid_map")
	fields := strings.Fields(string(mapping))
	if err != nil || len(fields) != 3 || fields[0] != "0" || fields[1] == "0" || fields[2] != "1" || os.Geteuid() != 0 {
		t.Fatal("workspace fixture needs a single-user mount namespace")
	}
	var mounted syscall.Statfs_t
	if syscall.Statfs("/run", &mounted) != nil || mounted.Type != 0x01021994 {
		t.Fatal("workspace fixture needs a private /run tmpfs")
	}
	binary := os.Getenv("BLAZECORE_SWAP_TEST_BINARY")
	expectedDigest := os.Getenv("BLAZECORE_SWAP_TEST_SHA256")
	if !filepath.IsAbs(binary) || !blazeDockerID.MatchString(expectedDigest) {
		t.Fatal("provide an absolute workspace binary path and pinned sha256")
	}
	file, err := os.Open(binary)
	if err != nil {
		t.Fatal(err)
	}
	digest := sha256.New()
	_, err = io.Copy(digest, file)
	_ = file.Close()
	if err != nil || hex.EncodeToString(digest.Sum(nil)) != expectedDigest {
		t.Fatal("workspace binary digest mismatch")
	}
	stop := os.Getenv("WAYLANE_EDITOR_E2E_STOP")
	cert := os.Getenv("WAYLANE_EDITOR_E2E_CA")
	if !filepath.IsAbs(stop) || !filepath.IsAbs(cert) {
		t.Fatal("provide absolute paths for fixture stop marker and CA")
	}
	if _, err = os.Lstat(stop); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("fixture stop marker must not exist yet")
	}
	pem, err := os.ReadFile(cert)
	pool := x509.NewCertPool()
	if err != nil || !pool.AppendCertsFromPEM(pem) {
		t.Fatal("cannot read fixture TLS trust anchor")
	}
	ident := identity{UUID: os.Getenv("WAYLANE_EDITOR_E2E_NODE_UUID"), Secret: os.Getenv("WAYLANE_EDITOR_E2E_NODE_TOKEN")}
	if !blazeUUID.MatchString(ident.UUID) || !strings.HasPrefix(ident.Secret, "wl_node_"+ident.UUID+"_") {
		t.Fatal("fixture Node identity required")
	}
	state, err := os.MkdirTemp("", "vlan-node-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(state)
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
	defer cancel()
	dialer := websocket.Dialer{
		Subprotocols: []string{"waylane.pb.v1"}, HandshakeTimeout: 8 * time.Second,
		TLSClientConfig: &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12},
	}
	stream, err := wsControlConnectWithDialer(ctx, panel, ident, &dialer)
	if err != nil {
		t.Fatal("verified loopback WSS unavailable", err)
	}
	engine := &editorWorkspaceEngine{ctx: ctx, binary: binary, state: state}
	defer func() {
		wait, stop := context.WithTimeout(context.Background(), 5*time.Second)
		defer stop()
		_ = engine.Stop(wait)
	}()
	driver := &blazeCoreDriver{engine: engine, stateDir: state}
	control := make(chan error, 1)
	go func() {
		control <- runControlStreamDrivers(ctx, stream, ident, state, map[string]coreDriver{blazeCoreID: driver})
	}()
	tick := time.NewTicker(100 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case err = <-control:
			t.Fatal("fixture WSS ended before stop marker", err)
		case <-ctx.Done():
			_ = stream.Close()
			<-control
			t.Fatal("fixture stop marker was not received", ctx.Err())
		case <-tick.C:
			info, err := os.Lstat(stop)
			if err != nil || !info.Mode().IsRegular() {
				continue
			}
			cancel()
			_ = stream.Close()
			<-control
			t.Log("isolated Node WSS fixture stopped")
			return
		}
	}
}
