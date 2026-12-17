package main

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

const blazeTestHostname = "vpn.example.test"

func blazeTestCertificate(t *testing.T) (string, string, *x509.CertPool) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{
		SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: blazeTestHostname},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
		DNSNames: []string{blazeTestHostname}, KeyUsage: x509.KeyUsageDigitalSignature,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	private, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	cert := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(cert) {
		t.Fatal("invalid fixture certificate")
	}
	return string(cert), string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: private})), pool
}
func blazeProfileMessage(t *testing.T, revision int, host *string, ports map[string]int, cert, key string) *controlEnvelope {
	t.Helper()
	wire := map[string]any{"revision": float64(revision), "ports": map[string]any{}, "host": nil}
	for protocol, port := range ports {
		wire["ports"].(map[string]any)[protocol] = float64(port)
	}
	if host != nil {
		wire["host"] = *host
	}
	if cert != "" {
		wire["certificate"] = cert
	}
	if key != "" {
		wire["private_key"] = key
	}
	msg, err := newControlMessage(testSubjectA, blazeProfileKind, blazeCoreID, 1, wire)
	if err != nil {
		t.Fatal(err)
	}
	msg.Operation = "reload"
	return msg
}

func TestBlazeProfileRejectsInvalidEndpoints(t *testing.T) {
	cert, key, _ := blazeTestCertificate(t)
	host := blazeTestHostname
	if _, err := decodeBlazeProfile(blazeProfileMessage(t, 1, &host, map[string]int{"vless": 18443}, cert, key)); err != nil {
		t.Fatal("valid native profile rejected", err)
	}
	for _, ports := range []map[string]int{{"vless": 443}, {"vless": 18443, "trojan": 18443}, {"socks": 18443}} {
		if _, err := decodeBlazeProfile(blazeProfileMessage(t, 1, &host, ports, cert, key)); err == nil {
			t.Fatal("invalid endpoint accepted")
		}
	}
	wrong := "other.example.test"
	if _, err := decodeBlazeProfile(blazeProfileMessage(t, 1, &wrong, map[string]int{"vless": 18443}, cert, key)); err == nil {
		t.Fatal("certificate hostname mismatch accepted")
	}
	if _, err := decodeBlazeProfile(blazeProfileMessage(t, 1, nil, map[string]int{}, cert, key)); err == nil {
		t.Fatal("disabled profile contains secret")
	}
}

type blazeProfileFixtureEngine struct {
	testBlazeEngine
	management blazeManagement
	checks     int
}

func (e *blazeProfileFixtureEngine) Management(_ context.Context, generation int, image string) (blazeManagement, error) {
	return e.management, nil
}
func (e *blazeProfileFixtureEngine) CheckProfile(context.Context, int, string) error {
	e.checks++
	return nil
}

func TestBlazeProfileJournalAndReloadRollback(t *testing.T) {
	dir, err := os.MkdirTemp("", "bc-profile-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	secret, err := newBlazeSecret()
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "admin.sock")
	listener, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	if err = os.Chmod(path, 0600); err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	generation := uint64(1)
	reloads := 0
	reject := false
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if r.Header.Get("Authorization") != "Bearer "+secret {
			w.WriteHeader(401)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/v1/runtime" && r.Method == "GET" {
			_ = json.NewEncoder(w).Encode(map[string]any{"epoch": testSubjectB, "generation": generation, "ready": true})
			return
		}
		if r.URL.Path != "/v1/runtime/reload" || r.Method != "POST" {
			w.WriteHeader(404)
			return
		}
		var expected struct {
			Epoch      string `json:"epoch"`
			Generation uint64 `json:"generation"`
		}
		if json.NewDecoder(r.Body).Decode(&expected) != nil || expected.Epoch != testSubjectB || expected.Generation != generation {
			w.WriteHeader(409)
			return
		}
		reloads++
		if reject {
			w.WriteHeader(422)
			return
		}
		generation++
		_ = json.NewEncoder(w).Encode(map[string]any{"epoch": testSubjectB, "generation": generation})
	}), ReadHeaderTimeout: time.Second}
	defer server.Close()
	go server.Serve(listener)
	engine := &blazeProfileFixtureEngine{management: blazeManagement{socket: path, secret: secret}}
	driver := &blazeCoreDriver{engine: engine, stateDir: privateBlazeTestState(t)}
	assertBlazeResult(t, driver, managedBlazeTestMessage(t, 1), "running", "")
	base := filepath.Join(driver.stateDir, "blazecore", "g-1")
	configDir := filepath.Join(base, "config")
	if err = os.MkdirAll(configDir, 0700); err != nil {
		t.Fatal(err)
	}
	initial, err := blazeManagedConfig(blazeContainerSocketDir, secret)
	if err != nil {
		t.Fatal(err)
	}
	active := filepath.Join(configDir, "config.json")
	if err = writeBlazePrivate(active, initial); err != nil {
		t.Fatal(err)
	}
	cert, key, _ := blazeTestCertificate(t)
	host := blazeTestHostname
	first := blazeProfileMessage(t, 1, &host, map[string]int{"vless": 18443}, cert, key)
	if result := driver.ApplyProfile(context.Background(), first); result["status"] != "applied" {
		t.Fatal("profile not applied", result)
	}
	accepted, err := os.ReadFile(active)
	if err != nil {
		t.Fatal(err)
	}
	if result := driver.ApplyProfile(context.Background(), first); result["status"] != "applied" {
		t.Fatal("idempotent replay failed", result)
	}
	mu.Lock()
	n := reloads
	reject = true
	mu.Unlock()
	if n != 1 || engine.starts != 1 || engine.checks != 1 {
		t.Fatal("profile replay reloaded or restarted the child")
	}
	conflict := blazeProfileMessage(t, 1, &host, map[string]int{"vless": 18444}, cert, key)
	if result := driver.ApplyProfile(context.Background(), conflict); result["error_code"] != "profile_conflict" {
		t.Fatal("conflicting revision accepted", result)
	}
	second := blazeProfileMessage(t, 2, &host, map[string]int{"vless": 18444}, cert, key)
	if result := driver.ApplyProfile(context.Background(), second); result["error_code"] != "profile_rejected" {
		t.Fatal("failed activation acknowledged", result)
	}
	disk, err := os.ReadFile(active)
	if err != nil || !bytes.Equal(accepted, disk) {
		t.Fatal("rejected profile did not restore persisted config", err)
	}
	mu.Lock()
	reject = false
	mu.Unlock()
	if result := driver.ApplyProfile(context.Background(), blazeProfileMessage(t, 3, nil, map[string]int{}, "", "")); result["status"] != "applied" {
		t.Fatal("disable profile failed", result)
	}
	disk, err = os.ReadFile(active)
	if err != nil || !bytes.Equal(initial, disk) || engine.starts != 1 {
		t.Fatal("disable did not restore private profile", err)
	}

	// The panel and driver can negotiate document support while this already
	// running pinned Core still has only its legacy management endpoints.
	mu.Lock()
	reloadsBefore := reloads
	mu.Unlock()
	checksBefore := engine.checks
	journalBefore, err := os.ReadFile(filepath.Join(base, "profile.json"))
	if err != nil {
		t.Fatal(err)
	}
	v1, err := newControlMessage(testSubjectA, blazeProfileKind, blazeCoreID, 1, map[string]any{
		"revision": float64(4), "ports": map[string]any{}, "host": nil,
		"document":   map[string]any{"version": float64(1)},
		"allow_swap": true, "operation_id": testSubjectB,
	})
	if err != nil {
		t.Fatal(err)
	}
	v1.Operation = "check"
	if result := driver.ApplyProfile(context.Background(), v1); result["error_code"] != "profile_restart_required" {
		t.Fatalf("legacy runtime accepted a v1 document: %v", result)
	}
	afterConfig, err := os.ReadFile(active)
	if err != nil || !bytes.Equal(afterConfig, initial) {
		t.Fatal("unsupported document changed active legacy config", err)
	}
	afterJournal, err := os.ReadFile(filepath.Join(base, "profile.json"))
	if err != nil || !bytes.Equal(journalBefore, afterJournal) {
		t.Fatal("unsupported document changed profile journal", err)
	}
	mu.Lock()
	reloadsAfter := reloads
	mu.Unlock()
	if reloadsAfter != reloadsBefore || engine.checks != checksBefore {
		t.Fatal("unsupported document entered legacy file reload")
	}
}

// Native acceptance intentionally binds only loopback, not a public port.
// It requires the already verified OCI binary; no downloads in source CI.
// The client process uses the native protocol implementations from the same
// verified release. Only synthetic loopback traffic is accepted by this test.
func blazeNativeClientExchange(ctx context.Context, socket string, target int, body string) error {
	dialer := net.Dialer{Timeout: time.Second}
	c, err := dialer.DialContext(ctx, "unix", socket)
	if err != nil {
		return err
	}
	defer c.Close()
	if err = c.SetDeadline(time.Now().Add(3 * time.Second)); err != nil {
		return err
	}
	if _, err = c.Write([]byte{5, 1, 0}); err != nil {
		return err
	}
	var greeting [2]byte
	if _, err = io.ReadFull(c, greeting[:]); err != nil || greeting != [2]byte{5, 0} {
		return fmt.Errorf("SOCKS greeting rejected: %v", err)
	}
	req := binary.BigEndian.AppendUint16([]byte{5, 1, 0, 1, 127, 0, 0, 1}, uint16(target))
	if _, err = c.Write(req); err != nil {
		return err
	}
	var head [4]byte
	if _, err = io.ReadFull(c, head[:]); err != nil || head[0] != 5 || head[1] != 0 {
		return fmt.Errorf("SOCKS connect rejected: %v", err)
	}
	var size int
	switch head[3] {
	case 1:
		size = 4
	case 4:
		size = 16
	case 3:
		var n [1]byte
		if _, err = io.ReadFull(c, n[:]); err != nil {
			return err
		}
		size = int(n[0])
	default:
		return fmt.Errorf("invalid SOCKS address type")
	}
	if _, err = io.CopyN(io.Discard, c, int64(size+2)); err != nil {
		return err
	}
	if _, err = io.WriteString(c, body); err != nil {
		return err
	}
	got := make([]byte, len(body))
	if _, err = io.ReadFull(c, got); err != nil {
		return err
	}
	if string(got) != body {
		return fmt.Errorf("unexpected native client echo")
	}
	return nil
}

func blazeNativeClientTraffic(t *testing.T, ctx context.Context, binaryPath, dir, host string,
	ports map[string]int, management blazeManagement) {
	t.Helper()
	protocols := []string{"vless", "vmess", "trojan"}
	listeners := make([]map[string]any, 0, len(protocols))
	for _, proto := range protocols {
		inner := map[string]any{"type": proto}
		switch proto {
		case "vless":
			inner["user_id"] = testKeyA
		case "vmess":
			inner["user_id"] = testKeyB
			inner["cipher"] = "any"
		case "trojan":
			inner["password"] = "synthetic-password"
		}
		listeners = append(listeners, map[string]any{
			"name": "client-" + proto, "path": filepath.Join(dir, "client-"+proto+".sock"),
			"protocol": map[string]any{"type": "socks", "udp_enabled": false},
			"rules": []any{map[string]any{"mask": "127.0.0.1/32", "action": "allow",
				"client_chain": map[string]any{"address": net.JoinHostPort("127.0.0.1", strconv.Itoa(ports[proto])),
					"protocol": map[string]any{"type": "tls", "verify": false, "sni_hostname": host, "protocol": inner},
				},
			}},
		})
	}
	// The separate tls.Dial test above verifies the synthetic certificate;
	// this fixture disables public-CA validation only on loopback.
	raw, err := json.Marshal(listeners)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "client.json")
	if err = writeBlazePrivate(path, raw); err != nil {
		t.Fatal(err)
	}
	if err = exec.Command(binaryPath, "check", path).Run(); err != nil {
		t.Fatal("native client config rejected", err)
	}
	client := exec.CommandContext(ctx, binaryPath, "-t", "1", "--no-reload", path)
	client.Stdout = io.Discard
	client.Stderr = io.Discard
	if err = client.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = client.Process.Signal(os.Interrupt); _ = client.Wait() }()
	for _, proto := range protocols {
		socket := filepath.Join(dir, "client-"+proto+".sock")
		deadline := time.Now().Add(5 * time.Second)
		for {
			if blazeProbeSOCKS(ctx, socket) == nil {
				break
			}
			if time.Now().After(deadline) {
				t.Fatal("native client not ready", proto)
			}
			time.Sleep(100 * time.Millisecond)
		}
	}
	target := nativeBlazeEcho(t)
	for _, proto := range protocols {
		if err = blazeNativeClientExchange(ctx, filepath.Join(dir, "client-"+proto+".sock"), target, "echo-"+proto); err != nil {
			t.Fatal("native managed TLS data path failed", proto, err)
		}
	}
	snapshot, err := management.Access(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = management.Replace(ctx, snapshot, []blazeGrant{}); err != nil {
		t.Fatal("revoke native TLS grants", err)
	}
	for _, proto := range protocols {
		if err = blazeNativeClientExchange(ctx, filepath.Join(dir, "client-"+proto+".sock"), target, "revoked"); err == nil {
			t.Fatal("revoked TLS credential accepted", proto)
		}
	}
	t.Log("real VLESS, VMess AEAD and Trojan TCP/TLS echo and revoke passed")
}

func TestBlazePublicTLSProfileNative(t *testing.T) {
	binaryPath := os.Getenv("BLAZECORE_TEST_BINARY")
	if binaryPath == "" {
		t.Skip("explicit verified Stable OCI binary required")
	}
	dir, err := os.MkdirTemp("", "bc-public-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	secret, err := newBlazeSecret()
	if err != nil {
		t.Fatal(err)
	}
	cert, key, roots := blazeTestCertificate(t)
	host := blazeTestHostname
	reservations := []net.Listener{}
	ports := map[string]int{}
	for _, protocol := range []string{"vless", "vmess", "trojan"} {
		l, e := net.Listen("tcp4", "127.0.0.1:0")
		if e != nil {
			t.Fatal(e)
		}
		reservations = append(reservations, l)
		ports[protocol] = l.Addr().(*net.TCPAddr).Port
	}
	defer func() {
		for _, l := range reservations {
			l.Close()
		}
	}()
	p, err := decodeBlazeProfile(blazeProfileMessage(t, 1, &host, ports, cert, key))
	if err != nil {
		t.Fatal(err)
	}
	candidate, err := materializeBlazeProfile(p, secret)
	if err != nil {
		t.Fatal(err)
	}
	candidate = []byte(strings.ReplaceAll(strings.ReplaceAll(string(candidate), blazeContainerSocketDir, dir), "0.0.0.0:", "127.0.0.1:"))
	initial, err := blazeManagedConfig(dir, secret)
	if err != nil {
		t.Fatal(err)
	}
	config := filepath.Join(dir, "config.json")
	if err = writeBlazePrivate(config, candidate); err != nil {
		t.Fatal(err)
	}
	if err = exec.Command(binaryPath, "check", config).Run(); err != nil {
		t.Fatal("native TLS protocol config rejected")
	}
	if err = writeBlazePrivate(config, initial); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	proc := exec.CommandContext(ctx, binaryPath, "-t", "1", "--no-reload", config)
	proc.Stdout = io.Discard
	proc.Stderr = io.Discard
	if err = proc.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = proc.Process.Signal(os.Interrupt); _ = proc.Wait() }()
	m := blazeManagement{socket: filepath.Join(dir, "admin.sock"), secret: secret}
	var runtime blazeRuntimeSnapshot
	deadline := time.Now().Add(5 * time.Second)
	for {
		runtime, err = m.Runtime(ctx)
		if err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("native private runtime unavailable", err)
		}
		time.Sleep(100 * time.Millisecond)
	}
	for _, l := range reservations {
		l.Close()
	}
	if err = writeBlazePrivate(config, candidate); err != nil {
		t.Fatal(err)
	}
	if _, err = m.Reload(ctx, runtime); err != nil {
		t.Fatal("native TLS reload failed", err)
	}
	snapshot, err := m.Access(ctx)
	if err != nil {
		t.Fatal(err)
	}
	grant := nativeBlazeGrant(testSubjectA, testKeyA)
	grant.Credentials = append(grant.Credentials, blazeCredential{Protocol: "vmess", UUID: testKeyB},
		blazeCredential{Protocol: "trojan", Password: "synthetic-password"})
	if _, err = m.Replace(ctx, snapshot, []blazeGrant{grant}); err != nil {
		t.Fatal(err)
	}
	dialer := &net.Dialer{Timeout: 2 * time.Second}
	for _, protocol := range []string{"vless", "vmess", "trojan"} {
		c, e := tls.DialWithDialer(dialer, "tcp", net.JoinHostPort("127.0.0.1", fmtPort(ports[protocol])),
			&tls.Config{ServerName: host, RootCAs: roots, MinVersion: tls.VersionTLS12})
		if e != nil {
			t.Fatal("TLS listener failed:", protocol, e)
		}
		if protocol == "vless" {
			id, _ := hex.DecodeString(strings.ReplaceAll(testKeyA, "-", ""))
			prefix := append([]byte{0}, id...)
			prefix = append(prefix, 0, 1)
			prefix = binary.BigEndian.AppendUint16(prefix, uint16(nativeBlazeEcho(t)))
			prefix = append(prefix, 1, 127, 0, 0, 1)
			if _, e = c.Write(prefix); e != nil {
				c.Close()
				t.Fatal(e)
			}
			nativeBlazeExchange(t, c, "blaze-tls", true)
		}
		c.Close()
	}
	blazeNativeClientTraffic(t, ctx, binaryPath, dir, host, ports, m)
	current, err := m.Runtime(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err = writeBlazePrivate(config, initial); err != nil {
		t.Fatal(err)
	}
	if _, err = m.Reload(ctx, current); err != nil {
		t.Fatal("disable public TLS failed", err)
	}
	for _, port := range ports {
		if conn, e := net.DialTimeout("tcp", net.JoinHostPort("127.0.0.1", fmtPort(port)), time.Second); e == nil {
			conn.Close()
			t.Fatal("retired TLS port still accepts connections")
		}
	}
}
func fmtPort(port int) string {
	return strconv.Itoa(port)
}
