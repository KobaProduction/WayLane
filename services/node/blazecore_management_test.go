package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"google.golang.org/protobuf/types/known/structpb"
)

func TestBlazeStableProfileAndRuntime(t *testing.T) {
	if !blazeDriverSupported() {
		t.Skip("Linux amd64")
	}
	dir := privateBlazeTestState(t)
	docker := &testBlazeDocker{version: blazeStableVersion}
	var checked string
	r := &blazeChildRuntime{runner: docker, stateDir: dir, probe: func(context.Context, string) error { return nil },
		managementReady: func(_ context.Context, base string) error { checked = base; return nil }}
	if err := r.Start(context.Background(), 1, blazeStableImage); err != nil {
		t.Fatal(err)
	}
	base := filepath.Join(dir, "blazecore", "g-1")
	if checked != base {
		t.Fatal("management readiness not checked")
	}
	token, err := os.ReadFile(filepath.Join(base, "admin-token"))
	if err != nil || !blazeSecretRE.Match(token) {
		t.Fatal("private bearer missing")
	}
	config, err := os.ReadFile(filepath.Join(base, "config", "config.json"))
	if err != nil || !bytes.Contains(config, token) || !bytes.Contains(config, []byte("managed_users")) {
		t.Fatal("native management materialization failed")
	}
	for _, name := range []string{"admin-token", "config/config.json"} {
		info, err := os.Stat(filepath.Join(base, name))
		if err != nil || info.Mode().Perm() != 0600 {
			t.Fatal("private file mode incorrect")
		}
	}
	for _, args := range docker.commands {
		if strings.Contains(strings.Join(args, " "), string(token)) {
			t.Fatal("bearer exposed in Docker arguments")
		}
	}
	fixture, err := os.ReadFile("../../shared/contracts/blazecore-managed-pilot.json")
	if err != nil || !validBlazeConfigForImage(fixture, blazeStableImage) || validBlazeConfig(fixture) {
		t.Fatal("stable profile contract mismatch")
	}
	r.managementReady = func(context.Context, string) error { return errors.New("not ready") }
	if r.Healthy(context.Background(), 1, blazeStableImage) == nil {
		t.Fatal("SOCKS alone accepted as management readiness")
	}
}

const testSubjectA = "11111111-1111-4111-8111-111111111111"
const testSubjectB = "22222222-2222-4222-8222-222222222222"
const testKeyA = "33333333-3333-4333-8333-333333333333"
const testKeyB = "44444444-4444-4444-8444-444444444444"
const testKeyRotated = "55555555-5555-4555-8555-555555555555"

func nativeBlazeDial(t *testing.T, path, key string, port int) net.Conn {
	t.Helper()
	c, err := net.DialTimeout("unix", path, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	c.SetDeadline(time.Now().Add(3 * time.Second))
	id, err := hex.DecodeString(strings.ReplaceAll(key, "-", ""))
	if err != nil {
		t.Fatal(err)
	}
	prefix := append([]byte{0}, id...)
	prefix = append(prefix, 0, 1)
	prefix = binary.BigEndian.AppendUint16(prefix, uint16(port))
	prefix = append(prefix, 1, 127, 0, 0, 1)
	if _, err = c.Write(prefix); err != nil {
		t.Fatal(err)
	}
	return c
}
func nativeBlazeExchange(t *testing.T, c net.Conn, body string, first bool) {
	t.Helper()
	c.SetDeadline(time.Now().Add(3 * time.Second))
	if _, err := io.WriteString(c, body); err != nil {
		t.Fatal(err)
	}
	want := []byte(body)
	if first {
		want = append([]byte{0, 0}, want...)
	}
	got := make([]byte, len(want))
	if _, err := io.ReadFull(c, got); err != nil || !bytes.Equal(got, want) {
		t.Fatalf("managed VLESS traffic mismatch: %v", err)
	}
}
func nativeBlazeClosed(t *testing.T, c net.Conn) {
	t.Helper()
	c.SetReadDeadline(time.Now().Add(3 * time.Second))
	var b [1]byte
	n, err := c.Read(b[:])
	if n != 0 || err == nil {
		t.Fatal("revoked session still returned data")
	}
	if ne, ok := err.(net.Error); ok && ne.Timeout() {
		t.Fatal("session not revoked before deadline")
	}
}
func nativeBlazeEcho(t *testing.T) int {
	t.Helper()
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	go func() {
		for {
			c, e := l.Accept()
			if e != nil {
				return
			}
			go func() { defer c.Close(); c.SetDeadline(time.Now().Add(30 * time.Second)); _, _ = io.Copy(c, c) }()
		}
	}()
	return l.Addr().(*net.TCPAddr).Port
}
func nativeBlazeGrant(subject, key string) blazeGrant {
	return blazeGrant{Subject: subject, Credentials: []blazeCredential{{Protocol: "vless", UUID: key}}, ExpiresAt: uint64(time.Now().Unix() + 120)}
}
func nativeBlazeTotals(t *testing.T, s blazeAccessSnapshot, subject string, bytes string) {
	t.Helper()
	for _, x := range s.Subjects {
		if x.Subject == subject {
			if x.Upload != bytes || x.Download != bytes {
				t.Fatalf("unexpected cumulative totals for subject: %s/%s", x.Upload, x.Download)
			}
			return
		}
	}
	t.Fatal("subject missing from accounting")
}

// Run with the verified binary extracted from the pinned Stable OCI layer.
// Ordinary source gates do not download or silently substitute a binary.
func TestBlazeStableNativeManagement(t *testing.T) {
	binaryPath := os.Getenv("BLAZECORE_TEST_BINARY")
	if binaryPath == "" {
		t.Skip("explicit verified Stable OCI binary required")
	}
	if out, err := exec.Command(binaryPath, "--version").Output(); err != nil || strings.SplitN(string(out), "\n", 2)[0] != blazeStableVersion {
		t.Fatal("wrong native binary")
	}
	dir, err := os.MkdirTemp("", "bc-management-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	secret, err := newBlazeSecret()
	if err != nil {
		t.Fatal(err)
	}
	config, err := blazeManagedConfig(dir, secret)
	if err != nil {
		t.Fatal(err)
	}
	configPath := filepath.Join(dir, "config.json")
	if err = writeBlazePrivate(configPath, config); err != nil {
		t.Fatal(err)
	}
	if err = exec.Command(binaryPath, "check", configPath).Run(); err != nil {
		t.Fatal("native JSON preflight failed")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
	defer cancel()
	proc := exec.CommandContext(ctx, binaryPath, "-t", "1", "--no-reload", configPath)
	proc.Stdout = io.Discard
	proc.Stderr = io.Discard
	if err = proc.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if proc.Process != nil && proc.ProcessState == nil {
			_ = proc.Process.Signal(os.Interrupt)
			_ = proc.Wait()
		}
	}()
	m := blazeManagement{socket: filepath.Join(dir, "admin.sock"), secret: secret}
	var runtime blazeRuntimeSnapshot
	deadline := time.Now().Add(5 * time.Second)
	for {
		runtime, err = m.Runtime(ctx)
		if err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("native management startup failed:", err)
		}
		time.Sleep(100 * time.Millisecond)
	}
	snapshot, err := m.Access(ctx)
	if err != nil || len(snapshot.Subjects) != 0 || snapshot.Epoch != runtime.Epoch {
		t.Fatal("initial access directory not empty", err)
	}
	wrong := m
	wrong.secret = strings.Repeat("a", 64)
	if _, err = wrong.Access(ctx); err == nil {
		t.Fatal("wrong bearer accepted")
	}
	port := nativeBlazeEcho(t)
	listener := filepath.Join(dir, "vless.sock")
	nativeBlazeClosed(t, nativeBlazeDial(t, listener, testKeyA, port))
	grants := []blazeGrant{nativeBlazeGrant(testSubjectA, testKeyA), nativeBlazeGrant(testSubjectB, testKeyB)}
	for i := range grants {
		grants[i].ExpiresAt = uint64(time.Now().Unix() + 90)
	}
	engine := &nativeBlazeAccessEngine{management: m}
	driver := &blazeCoreDriver{engine: engine, stateDir: privateBlazeTestState(t)}
	sync := blazeSyncTestMessage(t, 1, snapshot, grants)
	reports := exerciseNativeBlazeWSS(t, ctx, driver, sync)
	if reports[0].Epoch != snapshot.Epoch || reports[0].Revision != snapshot.Revision ||
		reports[1].Epoch != snapshot.Epoch || reports[1].Revision != snapshot.Revision+1 {
		t.Fatal("WSS reconciliation did not apply exact grant revision")
	}
	receipt := blazeAccessReceipt{Epoch: reports[1].Epoch, Revision: reports[1].Revision}
	if err := driver.ReconcileAccess(ctx, sync); !errors.Is(err, errBlazeConflict) {
		t.Fatal("stale WSS revision not rejected", err)
	}
	replay, err := m.Replace(ctx, snapshot, grants)
	if err != nil || !replay.Replay || replay.Revision != receipt.Revision {
		t.Fatal("byte-identical replay failed", err)
	}
	if _, err = m.Revoke(ctx, snapshot, testSubjectA); !errors.Is(err, errBlazeConflict) {
		t.Fatal("stale revision accepted", err)
	}
	a := nativeBlazeDial(t, listener, testKeyA, port)
	nativeBlazeExchange(t, a, "abc", true)
	b := nativeBlazeDial(t, listener, testKeyB, port)
	nativeBlazeExchange(t, b, "def", true)
	// Invalid candidate must not replace the graph. Restore the private file
	// even on rejection, so a later process restart never sees invalid JSON.
	if err = writeBlazePrivate(configPath, []byte("{")); err != nil {
		t.Fatal(err)
	}
	_, reloadErr := m.Reload(ctx, runtime)
	if err = writeBlazePrivate(configPath, config); err != nil {
		t.Fatal(err)
	}
	if !errors.Is(reloadErr, errBlazeRejected) {
		t.Fatal("invalid reload not rejected", reloadErr)
	}
	current, err := m.Runtime(ctx)
	if err != nil || current.Epoch != runtime.Epoch || *current.Generation != *runtime.Generation {
		t.Fatal("failed reload changed active generation", err)
	}
	candidate := bytes.Replace(config, []byte("waylane-blazecore-managed"), []byte("waylane-blazecore-reloaded"), 1)
	if err = writeBlazePrivate(configPath, candidate); err != nil {
		t.Fatal(err)
	}
	gen, err := m.Reload(ctx, current)
	if err != nil || gen <= *current.Generation {
		t.Fatal("valid reload not applied", err)
	}
	if _, err = m.Reload(ctx, current); !errors.Is(err, errBlazeConflict) {
		t.Fatal("stale reload accepted", err)
	}
	after, err := m.Access(ctx)
	if err != nil || after.Epoch != snapshot.Epoch || after.Revision != receipt.Revision {
		t.Fatal("reload did not preserve grants", err)
	}
	// Re-open after reload: existing TCP drains according to Core policy.
	a.Close()
	b.Close()
	a = nativeBlazeDial(t, listener, testKeyA, port)
	nativeBlazeExchange(t, a, "gh", true)
	b = nativeBlazeDial(t, listener, testKeyB, port)
	nativeBlazeExchange(t, b, "ij", true)
	if _, err = m.Upsert(ctx, after, nativeBlazeGrant(testSubjectA, testKeyRotated)); err != nil {
		t.Fatal("rotation failed", err)
	}
	nativeBlazeClosed(t, a)
	nativeBlazeClosed(t, nativeBlazeDial(t, listener, testKeyA, port))
	a = nativeBlazeDial(t, listener, testKeyRotated, port)
	nativeBlazeExchange(t, a, "kl", true)
	after, err = m.Access(ctx)
	if err != nil {
		t.Fatal(err)
	}
	// A new WSS session replays lifecycle without restarting the child,
	// then replaces only the authorized set (B), revoking A.
	reports = exerciseNativeBlazeWSS(t, ctx, driver, blazeSyncTestMessage(t, 1, after, grants[1:]))
	if reports[0].Revision != after.Revision || reports[1].Revision != after.Revision+1 || engine.starts != 1 {
		t.Fatal("WSS reconnect/revocation changed lifecycle or failed CAS")
	}
	nativeBlazeClosed(t, a)
	nativeBlazeExchange(t, b, "mn", false)
	b.Close()
	after, err = m.Access(ctx)
	if err != nil {
		t.Fatal(err)
	}
	nativeBlazeTotals(t, after, testSubjectA, "7")
	nativeBlazeTotals(t, after, testSubjectB, "7")
	generation, report, err := driver.ReadAccess(ctx)
	if err != nil || generation != 1 || report["epoch"] != after.Epoch {
		t.Fatal("failed WSS traffic snapshot", err)
	}
	for _, item := range report["subjects"].([]any) {
		subject := item.(map[string]any)
		if subject["uplink"] != "7" || subject["downlink"] != "7" {
			t.Fatal("WSS counters are not exact decimal cumulative values")
		}
	}
	// A process restart must deny prior credentials and use a new epoch.
	if err = proc.Process.Signal(os.Interrupt); err != nil {
		t.Fatal(err)
	}
	if err = proc.Wait(); err != nil {
		t.Fatal("graceful exit failed", err)
	}
	proc = exec.CommandContext(ctx, binaryPath, "-t", "1", "--no-reload", configPath)
	proc.Stdout = io.Discard
	proc.Stderr = io.Discard
	if err = proc.Start(); err != nil {
		t.Fatal(err)
	}
	deadline = time.Now().Add(5 * time.Second)
	var restarted blazeAccessSnapshot
	for {
		restarted, err = m.Access(ctx)
		if err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("restart did not expose private management", err)
		}
		time.Sleep(100 * time.Millisecond)
	}
	if restarted.Epoch == after.Epoch || restarted.Revision != 0 || len(restarted.Subjects) != 0 {
		t.Fatal("restart did not reset access epoch")
	}
	nativeBlazeClosed(t, nativeBlazeDial(t, listener, testKeyB, port))
	if _, err = m.Replace(ctx, after, grants); !errors.Is(err, errBlazeConflict) {
		t.Fatal("old epoch accepted", err)
	}
	if err = driver.ReconcileAccess(ctx, blazeSyncTestMessage(t, 1, after, grants[1:])); !errors.Is(err, errBlazeConflict) {
		t.Fatal("old epoch accepted by WSS adapter", err)
	}
	if err = driver.ReconcileAccess(ctx, blazeSyncTestMessage(t, 1, restarted, grants[1:])); err != nil {
		t.Fatal("fresh epoch reconciliation failed", err)
	}
	b = nativeBlazeDial(t, listener, testKeyB, port)
	nativeBlazeExchange(t, b, "rs", true)
	nativeBlazeClosed(t, nativeBlazeDial(t, listener, testKeyRotated, port))
	// A disconnected controller cannot extend an absolute lease. A live
	// session with a deliberately short lease must be closed by the Core.
	currentAccess, err := m.Access(ctx)
	if err != nil {
		t.Fatal(err)
	}
	shortLease := grants[1]
	shortLease.ExpiresAt = uint64(time.Now().Unix() + 2)
	if err = driver.ReconcileAccess(ctx, blazeSyncTestMessage(t, 1, currentAccess, []blazeGrant{shortLease})); err != nil {
		t.Fatal("short lease rejected", err)
	}
	nativeBlazeClosed(t, b)
	nativeBlazeClosed(t, nativeBlazeDial(t, listener, testKeyB, port))
	b.Close()

	t.Log("real Stable management: two VLESS subjects, CAS/replay, rollback/reload, rotation/revocation, cumulative counters and fail-closed restart passed")
}

func counterFixture(t *testing.T) (blazeManagement, chan string) {
	t.Helper()
	dir, err := os.MkdirTemp("", "bc-counters-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	path := filepath.Join(dir, "admin.sock")
	listener, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	if err = os.Chmod(path, 0600); err != nil {
		t.Fatal(err)
	}
	secret, err := newBlazeSecret()
	if err != nil {
		t.Fatal(err)
	}
	responses := make(chan string, 2)
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+secret {
			w.WriteHeader(401)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, <-responses)
	}), ReadHeaderTimeout: time.Second}
	t.Cleanup(func() { server.Close() })
	go server.Serve(listener)
	return blazeManagement{socket: path, secret: secret}, responses
}

func TestPeerAccountingRequiredForAdmissionAndRenewal(t *testing.T) {
	m, responses := counterFixture(t)
	ctx := context.Background()
	if err := m.checkPeerAccounting(ctx, nil); err != nil {
		t.Fatal("withdrawal blocked", err)
	}
	if err := m.checkPeerAccounting(ctx, []blazePeer{{}}); err != errBlazeRejected {
		t.Fatal("unlabelled peer accepted", err)
	}
	peers := []blazePeer{{peerLabels: peerLabels{testSubjectB, strings.Repeat("a", 32), strings.Repeat("b", 32)}}}
	responses <- `{"traffic_stats":1}`
	if err := m.checkPeerAccounting(ctx, peers); err != nil {
		t.Fatal(err)
	}
	responses <- `{"wireguard_peers":1}`
	if err := m.checkPeerAccounting(ctx, peers); err != errBlazeUnsupported {
		t.Fatal("renewal without accounting", err)
	}
}

func TestPeerTrafficFrameOverflowRetainsFinalReadings(t *testing.T) {
	payload := map[string]any{"peer_sync_id": testSubjectB, "peer_usage": []any{strings.Repeat("x", maxControlFrameBytes)}}
	msg, err := blazeAccessMessage(testSubjectA, 1, payload)
	if err != nil || !msg.Payload.Fields["peer_usage_gap"].GetBoolValue() || msg.Payload.Fields["peer_usage"] != nil {
		t.Fatal("expected an explicit gap", err)
	}
	if _, err := msg.MarshalBinary(); err != nil {
		t.Fatal(err)
	}
	driver := &blazeCoreDriver{peers: &livePeerSet{syncID: testSubjectB, retired: []blazePeer{{}}}}
	driver.peerUsageSent(payload)
	if len(driver.peers.retired) != 1 {
		t.Fatal("undelivered usage cleared")
	}
}

func TestBlazePeerTrafficPages(t *testing.T) {
	m, responses := counterFixture(t)
	ctx := context.Background()
	responses <- `{"wireguard_peers":1}`
	if ok, err := m.supportsPeerTraffic(ctx); err != nil || ok {
		t.Fatal("old core must omit usage", err)
	}
	gen := uint64(2)
	rt := blazeRuntimeSnapshot{Generation: &gen, Epoch: testSubjectA}
	labels := peerLabels{testSubjectB, strings.Repeat("a", 32), strings.Repeat("b", 32)}
	peers := []blazePeer{{peerLabels: labels, Inbound: "red"}}
	row := trafficDetail{peerLabels: labels, ID: 8, Inbound: "red", Protocol: "wireguard", Basis: "inner_ip", Upload: "9007199254740993", Download: "40"}
	page := trafficPage{Epoch: rt.Epoch, Generation: gen, Complete: true, Group: "detail", Rows: []trafficDetail{row}}
	send := func(p trafficPage) {
		b, err := json.Marshal(p)
		if err != nil {
			t.Fatal(err)
		}
		responses <- string(b)
	}
	first := page
	first.Next = &gen
	first.Rows = []trafficDetail{{ID: 2, Protocol: "vless", peerLabels: labels}}
	send(first)
	send(page)
	rows, err := m.peerUsage(ctx, rt, peers)
	if err != nil || len(rows) != 1 || rows[0].([]any)[2] != row.Upload {
		t.Fatal("paged counter", rows, err)
	}
	for _, change := range []func(*trafficPage){
		func(p *trafficPage) { p.Complete = false },
		func(p *trafficPage) { p.Generation++ },
		func(p *trafficPage) { p.Epoch = testSubjectB },
		func(p *trafficPage) { p.Rows[0].Device = labels.Peer },
		func(p *trafficPage) { p.Rows[0].Upload = "18446744073709551615" },
		func(p *trafficPage) { p.Rows[0].Download = "-1" },
		func(p *trafficPage) { p.Rows[0].ID = 2 },
	} {
		bad := page
		bad.Rows = []trafficDetail{row}
		change(&bad)
		send(first)
		send(bad)
		if rows, err := m.peerUsage(ctx, rt, peers); err == nil || rows != nil {
			t.Fatal("accepted invalid page")
		}
	}
}

func TestBlazeManagementCounterPrecisionAndInvalidSnapshots(t *testing.T) {
	m, responses := counterFixture(t)
	sample := func(up, down string) string {
		return "{\"epoch\":\"" + testSubjectA + "\",\"revision\":18446744073709551614,\"subjects\":[{\"subject\":\"" + testSubjectB + "\",\"expires_at\":null,\"active_sessions\":0,\"upload\":\"" + up + "\",\"download\":\"" + down + "\"}]}"
	}
	responses <- sample("18446744073709551615", "9007199254740993")
	got, err := m.Access(context.Background())
	if err != nil || got.Revision != ^uint64(0)-1 || got.Subjects[0].Upload != "18446744073709551615" || got.Subjects[0].Download != "9007199254740993" {
		t.Fatal("64-bit precision lost", err)
	}
	for _, invalid := range []string{sample("18446744073709551616", "0"), sample("-1", "0"), sample("01", "0"), sample("1", "1") + "{}"} {
		responses <- invalid
		if _, err = m.Access(context.Background()); err == nil {
			t.Fatal("malformed cumulative snapshot accepted")
		}
	}
}

func TestBlazeStableDesiredRejectsMixedProfiles(t *testing.T) {
	msg := blazeTestMessage(t, 1, "deploy")
	var oldConfig any
	if err := json.Unmarshal([]byte(blazeConfigJSON), &oldConfig); err != nil {
		t.Fatal(err)
	}
	legacy, err := structpb.NewValue(oldConfig)
	if err != nil {
		t.Fatal(err)
	}
	msg.Payload.Fields["config"] = legacy
	msg.Payload.Fields["image"] = structpb.NewStringValue(blazeStableImage)
	if _, err := decodeBlazeDesired(msg.Payload); err == nil {
		t.Fatal("unmanaged config accepted with official release")
	}
	var config any
	if err := json.Unmarshal([]byte(blazeManagedConfigJSON), &config); err != nil {
		t.Fatal(err)
	}
	value, err := structpb.NewValue(config)
	if err != nil {
		t.Fatal(err)
	}
	msg.Payload.Fields["config"] = value
	d, err := decodeBlazeDesired(msg.Payload)
	if err != nil || d.Image != blazeStableImage || string(d.Config) != blazeManagedConfigJSON {
		t.Fatal("managed desired rejected", err)
	}
	driver := &blazeCoreDriver{engine: &testBlazeEngine{}, stateDir: privateBlazeTestState(t)}
	assertBlazeResult(t, driver, msg, "running", "")
	msg.Payload.Fields["image"] = structpb.NewStringValue(blazeTestImage())
	if _, err = decodeBlazeDesired(msg.Payload); err != nil {
		t.Fatal("managed config rejected for another immutable official release", err)
	}
	msg.Payload.Fields["config"] = legacy
	if _, err = decodeBlazeDesired(msg.Payload); err == nil {
		t.Fatal("unmanaged config accepted for another immutable official release")
	}
}
