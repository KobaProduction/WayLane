package main

import (
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

func testPeerKeys(t *testing.T) (string, string) {
	t.Helper()
	key, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return base64.StdEncoding.EncodeToString(key.Bytes()), base64.StdEncoding.EncodeToString(key.PublicKey().Bytes())
}

func TestRetiredPeerAtFullCapacity(t *testing.T) {
	active := make([]blazePeer, 4096)
	for i := range active {
		active[i] = blazePeer{peerLabels: peerLabels{Peer: fmt.Sprintf("%032x", i+1)}, Expires: 20}
	}
	previous := append([]blazePeer(nil), active...)
	previous[0].Peer = fmt.Sprintf("%032x", 4097)
	retired := retiredTrafficLabels(previous, active, 10)
	if len(retired) != 1 || retired[0].Peer != previous[0].Peer {
		t.Fatal("full replacement discarded the final reading")
	}
}

func TestRetiredPeerSurvivesIncompleteOrSupersededReport(t *testing.T) {
	previous := []blazePeer{{peerLabels: peerLabels{Peer: "peer"}, Inbound: "wg", Public: "public", Expires: 20}}
	retired := retiredTrafficLabels(previous, nil, 10)
	retired = retiredTrafficLabels(retired, nil, 15)
	if len(retired) != 1 || retired[0].Public != "" || len(retiredTrafficLabels(retired, nil, 20)) != 0 {
		t.Fatal("pending usage must retain only unexpired identity labels")
	}
	driver := &blazeCoreDriver{peers: &livePeerSet{syncID: "current", retired: retired}}
	driver.peerUsageSent(map[string]any{"peer_sync_id": "current", "peer_usage_gap": true})
	driver.peerUsageSent(map[string]any{"peer_sync_id": "previous", "peer_usage": []any{}})
	if len(driver.peers.retired) != 1 {
		t.Fatal("final reading lost")
	}
	driver.peerUsageSent(map[string]any{"peer_sync_id": "current", "peer_usage": []any{}})
	if len(driver.peers.retired) != 0 {
		t.Fatal("delivered reading retained")
	}
}

func TestBlazePeerOverlayRejectsUnownedRoutes(t *testing.T) {
	_, public := testPeerKeys(t)
	_, manual := testPeerKeys(t)
	base := []byte(fmt.Sprintf(`{"version":1,"inbounds":{"a":{"listen":"127.0.0.1:51820","protocol":{"type":"wireguard","addresses":["10.77.0.1/16"],"peers":[{"public_key":"%s","allowed_ips":["10.77.0.2/32"]}]}}}}`, manual))
	valid := blazePeer{peerLabels{}, "a", public, []string{"10.77.0.3/32"}, time.Now().Unix() + 60, nil}
	if _, err := peerCandidate(base, []blazePeer{valid}); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{"10.77.0.0/32", "10.77.0.1/32", "10.77.0.2/32", "10.78.0.2/32", "10.77.0.3/24", "10.77.255.255/32"} {
		peer := valid
		peer.Addresses = []string{bad}
		if _, err := peerCandidate(base, []blazePeer{peer}); err == nil {
			t.Fatal("invalid address admitted", bad)
		}
	}
	other := valid
	other.Inbound = "b"
	duplicate := valid
	duplicate.Public = manual
	for _, peers := range [][]blazePeer{{other}, {duplicate}, {valid, valid}} {
		if _, err := peerCandidate(base, peers); err == nil {
			t.Fatal("invalid peer overlay accepted")
		}
	}
}

func TestBlazePeerOverlayAtomicFragments(t *testing.T) {
	now := time.Now()
	_, public := testPeerKeys(t)
	peer := blazePeer{peerLabels{}, "wg", public, []string{"10.77.0.2/32"}, now.Unix() + 60, nil}
	frame := func(part int, id string, size int) *controlEnvelope {
		t.Helper()
		records := make([]blazePeer, size)
		for index := range records {
			records[index] = peer
		}
		raw, err := json.Marshal(blazePeerSync{testSubjectA, "1", "3", id, records, part, 2})
		if err != nil {
			t.Fatal(err)
		}
		var payload map[string]any
		if err := json.Unmarshal(raw, &payload); err != nil {
			t.Fatal(err)
		}
		msg, err := newControlMessage(testSubjectA, blazeSyncKind, blazeCoreID, 1, payload)
		if err != nil {
			t.Fatal(err)
		}
		msg.Operation = "peers"
		return msg
	}
	var parts peerAssembly
	start, end := frame(1, testSubjectA, 512), frame(2, testSubjectA, 1)
	begin := func() {
		t.Helper()
		if result, err := parts.accept(start, now); err != nil || result != nil {
			t.Fatal("incomplete set reached the driver", err)
		}
	}
	reject := func(msg *controlEnvelope, at time.Time) {
		t.Helper()
		if result, err := parts.accept(msg, at); err == nil || result != nil {
			t.Fatal("accepted an invalid snapshot")
		}
	}
	reject(end, now)
	reject(frame(1, testSubjectA, 1), now)
	begin()
	reject(frame(2, testSubjectB, 1), now)
	reject(end, now)
	begin()
	end.Generation++
	reject(end, now)
	end.Generation--
	begin()
	peer.Expires = now.Unix() + 85
	reject(frame(2, testSubjectA, 1), now.Add(61*time.Second))
	begin()
	snapshot, err := parts.accept(end, now)
	if err != nil || snapshot == nil || len(snapshot.Peers) != 513 {
		t.Fatal("missing assembled grant set", err)
	}
	reject(end, now)
}

func TestBlazePeerOverlayRestartProof(t *testing.T) {
	driver := &blazeCoreDriver{stateDir: t.TempDir()}
	state := blazeState{AppliedGeneration: 1}
	base := driver.peerBase(1)
	if err := os.MkdirAll(filepath.Join(base, "config"), 0700); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(base, "config", "config.json")
	original := []byte(`{"inbounds":{}}`)
	old := blazeProfileJournal{Status: "applied", Revision: 2, DocumentV1: true, Hash: hashBlazeReplacementBytes(original),
		Epoch: testSubjectA, NativeGeneration: 4, PeerSyncID: testSubjectA}
	if err := saveBlazeProfileJournal(base, old); err != nil {
		t.Fatal(err)
	}
	generation := uint64(1)
	rt := blazeRuntimeSnapshot{Epoch: testSubjectB, Generation: &generation}
	evidence := map[string]any{}
	if err := writeBlazePrivate(file, []byte("{}")); err != nil {
		t.Fatal(err)
	}
	driver.reportPeerSync(state, rt, evidence)
	if len(evidence) != 0 {
		t.Fatal("unverified disk document was rebound")
	}
	if err := writeBlazePrivate(file, original); err != nil {
		t.Fatal(err)
	}
	driver.reportPeerSync(state, rt, evidence)
	if evidence["peer_document_revision"] != "2" || evidence["peer_sync_id"] != nil {
		t.Fatal("restart did not prove the base revision independently of old grants")
	}
}

func peerProcess(t *testing.T, path string) {
	t.Helper()
	proc := exec.Command(os.Getenv("BLAZECORE_TEST_BINARY"), "-t", "1", "--no-reload", path)
	if err := proc.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = proc.Process.Kill(); _ = proc.Wait() })
}

func peerDoc(t *testing.T, path string, doc any) []byte {
	t.Helper()
	raw, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	if err := writeBlazePrivate(path, raw); err != nil {
		t.Fatal(err)
	}
	return raw
}

func peerTestPort(t *testing.T) int {
	t.Helper()
	socket, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer socket.Close()
	return socket.LocalAddr().(*net.UDPAddr).Port
}

func peerClient(t *testing.T, dir, tag string, port int, server string, awg map[string]any, ip string) (blazePeer, string) {
	t.Helper()
	private, public := testPeerKeys(t)
	path := filepath.Join(dir, tag+".sock")
	leaf := map[string]any{"address": fmt.Sprintf("127.0.0.1:%d", port), "protocol": map[string]any{
		"type": "wireguard", "private_key": private, "public_key": server, "amnezia": awg, "addresses": []string{ip}, "allowed_ips": []string{"0.0.0.0/0"},
	}}
	if awg == nil {
		delete(nativeMap(leaf["protocol"]), "amnezia")
	}
	doc := map[string]any{"version": 1, "inbounds": map[string]any{"client": map[string]any{"path": path, "protocol": map[string]any{"type": "socks"}, "routing": "vpn"}},
		"routing": map[string]any{"vpn": map[string]any{"rules": []any{}, "default": map[string]any{"type": "route", "target": "vpn"}}},
		"groups":  map[string]any{"vpn": map[string]any{"client_chains": []any{leaf}}}}
	cfg := filepath.Join(dir, tag+".json")
	peerDoc(t, cfg, doc)
	peerProcess(t, cfg)
	return blazePeer{peerLabels{}, tag, public, []string{ip}, time.Now().Unix() + 75, nil}, path
}

func peerConnect(path string, address [4]byte, port int, wait time.Duration) (net.Conn, error) {
	c, err := net.DialTimeout("unix", path, wait)
	if err != nil {
		return nil, err
	}
	c.SetDeadline(time.Now().Add(wait))
	c.Write([]byte{5, 1, 0})
	response := make([]byte, 10)
	if _, err = io.ReadFull(c, response[:2]); err == nil {
		c.Write([]byte{5, 1, 0, 1, address[0], address[1], address[2], address[3], byte(port >> 8), byte(port)})
		_, err = io.ReadFull(c, response)
	}
	if err != nil || response[1] != 0 {
		c.Close()
		return nil, fmt.Errorf("SOCKS connection failed: %v", err)
	}
	return c, nil
}

func peerEcho(path string, port int, wait time.Duration) (net.Conn, error) {
	c, err := peerConnect(path, [4]byte{127, 0, 0, 1}, port, wait)
	if err != nil {
		return nil, err
	}
	response := make([]byte, 1)
	c.Write([]byte("X"))
	if _, err = io.ReadFull(c, response); err == nil && response[0] == 'X' {
		return c, nil
	}
	c.Close()
	return nil, fmt.Errorf("no echo: %v", err)
}

// The operator owns an extra key on blue. Its route conflicts with a new
// grant while red must still revoke an unrelated, previously active device.
func exercisePartialPeerSync(t *testing.T, d *blazeCoreDriver, m blazeManagement, rt blazeRuntimeSnapshot, keep []blazePeer) {
	t.Helper()
	ctx := context.Background()
	base := d.peerBase(1)
	active, err := readBlazeProfileJournal(base)
	if err != nil {
		t.Fatal(err)
	}
	servers, err := m.peerDirectory(ctx, rt)
	if err != nil {
		t.Fatal(err)
	}
	var id string
	for _, server := range servers {
		if server.Tag == "blue" {
			id = server.ID
		}
	}
	snap, err := m.peerState(ctx, rt, id, nil)
	if err != nil {
		t.Fatal(err)
	}
	_, external := testPeerKeys(t)
	_, conflicting := testPeerKeys(t)
	ips := []string{"10.78.0.5/32"}
	_, err = m.peerState(ctx, rt, id, &peerDelta{peerVersion: snap.peerVersion, Upsert: []peerEntry{{Public: external, Addresses: ips}}})
	if err != nil {
		t.Fatal(err)
	}
	want := append(keep, blazePeer{peerLabels{}, "blue", conflicting, ips, time.Now().Unix() + 60, nil})
	caps, err := m.peerCapabilities(ctx)
	if err != nil {
		t.Fatal(err)
	}
	err = d.syncHotPeers(ctx, base, m, rt, active, want, caps)
	if !errors.Is(err, errPeerWriteConflict) {
		t.Fatal("expected scoped route conflict", err)
	}
	owners, err := readPeerOwners(base, rt.Epoch)
	if err != nil || owners.Keys[id][conflicting] || owners.Keys[id][external] {
		t.Fatal("claimed rejected or foreign key", err)
	}
	if _, report, err := d.ReadAccess(ctx); err != nil || report["peer_sync_id"] != nil {
		t.Fatal("partial batch was acknowledged", err)
	}
	if d.expirePeers(ctx, time.Now(), false) {
		t.Fatal("could not recover partial batch")
	}
	snap, err = m.peerState(ctx, rt, id, nil)
	if err != nil || len(snap.Peers) != 2 {
		t.Fatal("lost unrelated peer on blue", err)
	}
	if _, err := m.peerState(ctx, rt, id, &peerDelta{peerVersion: snap.peerVersion, Revoke: []string{external}}); err != nil {
		t.Fatal(err)
	}
}

func TestBlazeNativePeerOverlay(t *testing.T) {
	if os.Getenv("BLAZECORE_TEST_BINARY") == "" {
		t.Skip("requires verified BlazeCore image binary")
	}
	for _, awg := range []bool{false, true} {
		t.Run(map[bool]string{true: "AmneziaWG", false: "WireGuard"}[awg], func(t *testing.T) { exercisePeerDirectory(t, awg) })
	}
}

type peerTestCore struct {
	driver     *blazeCoreDriver
	management blazeManagement
	runtime    blazeRuntimeSnapshot
	journal    blazeProfileJournal
	sync       func([]blazePeer, string) uint64
}

func peerTestDocument(t *testing.T) (string, string, map[string]any) {
	t.Helper()
	dir, err := os.MkdirTemp("", "peer-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	secret, err := newBlazeSecret()
	if err != nil {
		t.Fatal(err)
	}
	raw, err := blazeManagedDocumentConfig(dir, secret)
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err = json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	return dir, secret, doc
}

func launchPeerTestCore(t *testing.T, dir, secret string, doc map[string]any) peerTestCore {
	t.Helper()
	m := blazeManagement{socket: filepath.Join(dir, "admin.sock"), secret: secret}
	engine := &nativeBlazeAccessEngine{management: m}
	d := &blazeCoreDriver{engine: engine, stateDir: dir}
	assertBlazeResult(t, d, managedBlazeTestMessage(t, 1), "running", "")
	base := d.peerBase(1)
	if err := os.MkdirAll(filepath.Join(base, "config"), 0700); err != nil {
		t.Fatal(err)
	}
	cfg := filepath.Join(base, "config", "config.json")
	raw := peerDoc(t, cfg, doc)
	peerProcess(t, cfg)
	ctx := context.Background()
	var rt blazeRuntimeSnapshot
	var err error
	for deadline := time.Now().Add(4 * time.Second); ; time.Sleep(50 * time.Millisecond) {
		rt, err = m.Runtime(ctx)
		if err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal(err)
		}
	}
	j := blazeProfileJournal{Status: "applied", DocumentV1: true, Epoch: rt.Epoch, NativeGeneration: *rt.Generation, Hash: hashBlazeReplacementBytes(raw), Revision: 1}
	if err = saveBlazeProfileJournal(base, j); err != nil {
		t.Fatal(err)
	}
	syncPeers := func(entries []blazePeer, id string) uint64 {
		t.Helper()
		before, err := m.Runtime(ctx)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := json.Marshal(blazePeerSync{rt.Epoch, strconv.FormatUint(*before.Generation, 10), "1", id, entries, 1, 1})
		var payload map[string]any
		json.Unmarshal(body, &payload)
		msg, err := newControlMessage(testSubjectA, blazeSyncKind, blazeCoreID, 1, payload)
		if err != nil {
			t.Fatal(err)
		}
		msg.Operation = "peers"
		wire, err := new(peerAssembly).accept(msg, time.Now())
		if err != nil || wire == nil {
			t.Fatal("invalid snapshot", err)
		}
		if err = d.reconcilePeers(ctx, msg.Generation, wire); err != nil {
			t.Fatal(err)
		}
		_, report, err := d.ReadAccess(ctx)
		if err != nil || report["peer_sync_id"] != id {
			t.Fatal("unconfirmed peer update", err)
		}
		after, err := m.Runtime(ctx)
		if err != nil || after.Epoch != rt.Epoch {
			t.Fatal("core restarted", err)
		}
		return *after.Generation
	}
	return peerTestCore{d, m, rt, j, syncPeers}
}

func exercisePeerDirectory(t *testing.T, obfuscated bool) {
	dir, secret, doc := peerTestDocument(t)
	inbounds := nativeMap(doc["inbounds"])
	var peers []blazePeer
	var paths []string
	for i, tag := range []string{"red", "blue"} {
		port := peerTestPort(t)
		private, public := testPeerKeys(t)
		_, manual := testPeerKeys(t)
		awg := map[string]any{"version": "3.1", "s1": 12 + i, "s2": 24 + i, "h1": 101, "h2": 201, "h3": 301, "h4": 401}
		if !obfuscated {
			awg = nil
		}
		peer, path := peerClient(t, dir, tag, port, public, awg, fmt.Sprintf("10.%d.0.3/32", 77+i))
		paths = append(paths, path)
		peers = append(peers, peer)
		if i == 0 {
			sibling, otherPath := peerClient(t, dir, "red-other", port, public, awg, "10.77.0.4/32")
			sibling.Inbound = tag
			paths = append(paths, otherPath)
			peers = append(peers, sibling)
		}
		inbounds[tag] = map[string]any{"listen": fmt.Sprintf("127.0.0.1:%d", port), "transport": "udp", "routing": "waylane-direct", "protocol": map[string]any{
			"type": "wireguard", "private_key": private, "addresses": []string{fmt.Sprintf("10.%d.0.1/16", 77+i)}, "amnezia": awg,
			"peers": []any{map[string]any{"public_key": manual, "allowed_ips": []string{fmt.Sprintf("10.%d.0.2/32", 77+i)}}},
		}}
		protocol := nativeMap(nativeMap(inbounds[tag])["protocol"])
		if !obfuscated {
			delete(protocol, "amnezia")
		}
		if i == 1 {
			protocol["peers"] = []any{}
		}
	}
	core := launchPeerTestCore(t, dir, secret, doc)
	d, m, rt, j, syncPeers := core.driver, core.management, core.runtime, core.journal, core.sync
	base := d.peerBase(1)
	cfg := filepath.Join(base, "config", "config.json")
	ctx := context.Background()
	// A lost receipt leaves a durable pending journal. A restarted child
	// loads only the static document and must be able to sync again.
	interrupted, err := readBlazeProfileJournal(base)
	if err != nil {
		t.Fatal(err)
	}
	interrupted.Epoch, interrupted.PeerPending, interrupted.PeerActive = testSubjectA, true, true
	if err := saveBlazeProfileJournal(base, interrupted); err != nil {
		t.Fatal(err)
	}
	if d.expirePeers(ctx, time.Now(), true) {
		t.Fatal("restart recovery did not complete")
	}
	recovered, err := readBlazeProfileJournal(base)
	if err != nil || recovered.PeerPending || recovered.PeerActive || recovered.PeerSyncID != "" || recovered.Epoch != rt.Epoch {
		t.Fatal("stale epoch still owns peer state", err)
	}
	caps, err := m.peerCapabilities(ctx)
	if err != nil || caps.Peers == nil || *caps.Peers != 1 {
		t.Fatal("missing peer API", err)
	}
	traffic, err := m.supportsPeerTraffic(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !traffic {
		if err := d.reconcilePeers(ctx, 1, &blazePeerSync{Epoch: rt.Epoch, Generation: strconv.FormatUint(*rt.Generation, 10), Revision: "1", Peers: peers}); err == nil {
			t.Fatal("unmetered core accepted peers")
		}
		return
	}
	for i := range peers {
		peers[i].peerLabels = peerLabels{testSubjectA, fmt.Sprintf("%032x", i+1), fmt.Sprintf("%032x", i+11)}
	}
	// Lose the Node after both scoped writes and before the durable receipt.
	if err := d.syncHotPeers(ctx, base, m, rt, recovered, peers, caps); err != nil {
		t.Fatal(err)
	}
	d.peers = nil
	if d.expirePeers(ctx, time.Now(), true) {
		t.Fatal("unacknowledged writes were not reconciled")
	}
	// A document PUT can succeed while the observer loses its response.
	// Retained listeners must still lose their grants without acknowledging the swap.
	syncPeers(peers, testSubjectA)
	beforeSwap, err := readBlazeProfileJournal(base)
	if err != nil {
		t.Fatal(err)
	}
	outbounds := nativeMap(doc["outbounds"])
	outbounds["alternate"] = outbounds["direct"]
	route := nativeMap(nativeMap(doc["routing"])["waylane-direct"])
	nativeMap(route["default"])["target"] = "alternate"
	staged, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	if err := writeBlazePrivate(filepath.Join(base, "config", "candidate.json"), staged); err != nil {
		t.Fatal(err)
	}
	pending := pendingDocument(beforeSwap, 2, hashBlazeReplacementBytes(staged), rt)
	if err := saveBlazeProfileJournal(base, pending); err != nil {
		t.Fatal(err)
	}
	request, err := m.prepareSwap(ctx, rt, staged)
	if err != nil || request == nil {
		t.Fatal("swap preparation failed", err)
	}
	generation, err := m.swap(ctx, request)
	if err != nil || generation != *rt.Generation+1 {
		t.Fatal("swap failed", *rt.Generation, generation, err)
	}
	rt, err = m.Runtime(ctx)
	if err != nil || d.expirePeers(ctx, time.Now(), true) {
		t.Fatal("could not clean up retained listeners", err)
	}
	cleaned, err := readBlazeProfileJournal(base)
	if err != nil || cleaned.Status != "pending" || cleaned.PeerActive || cleaned.PeerPending {
		t.Fatal("unconfirmed profile promoted or peers not withdrawn", err)
	}
	if err := writeBlazePrivate(cfg, staged); err != nil {
		t.Fatal(err)
	}
	j.NativeGeneration, j.Hash = generation, pending.Hash
	if err := saveBlazeProfileJournal(base, j); err != nil {
		t.Fatal(err)
	}
	port := nativeBlazeEcho(t)
	first := syncPeers(peers[1:], testSubjectA)
	if first != *rt.Generation {
		t.Fatal("initial sync replaced the configuration")
	}
	survivor, err := peerEcho(paths[1], port, 4*time.Second)
	if err != nil {
		t.Fatal("first peer unavailable", err)
	}
	defer survivor.Close()
	if syncPeers(peers, testSubjectA) != first {
		t.Fatal("addition changed generation")
	}
	survivor.SetDeadline(time.Now().Add(2 * time.Second))
	survivor.Write([]byte("A"))
	if _, err := io.ReadFull(survivor, make([]byte, 1)); err != nil {
		t.Fatal("add closed sibling stream", err)
	}
	if syncPeers(peers, testSubjectB) != first {
		t.Fatal("unchanged renewal reloaded the core")
	}
	var existing []net.Conn
	for _, path := range paths {
		c, err := peerEcho(path, port, 4*time.Second)
		if err != nil {
			t.Fatal("peer not active", err)
		}
		defer c.Close()
		existing = append(existing, c)
	}
	if traffic {
		_, report, err := d.ReadAccess(ctx)
		samples, _ := report["peer_usage"].([]any)
		if err != nil || len(samples) != len(peers) {
			rows, readErr := m.peerUsage(ctx, rt, peers)
			t.Fatalf("expected all peer counters: %v %v %v", err, readErr, rows)
		}
		t.Logf("verified %d bidirectional peer counters", len(samples))
		for _, sample := range samples {
			row := sample.([]any)
			if row[2] == "0" || row[3] == "0" {
				t.Fatalf("missing traffic: %v", row)
			}
		}
	}
	exercisePartialPeerSync(t, d, m, rt, peers[1:])
	if c, err := peerEcho(paths[0], port, time.Second); err == nil {
		c.Close()
		t.Fatal("partial failure restored revoked access")
	}
	if syncPeers(peers[1:], testSubjectA) != first {
		t.Fatal("revocation changed generation")
	}
	for i, c := range existing {
		c.SetDeadline(time.Now().Add(2 * time.Second))
		c.Write([]byte("Z"))
		buf := make([]byte, 1)
		_, err := io.ReadFull(c, buf)
		if i == 0 && err == nil {
			t.Error("removed peer kept forwarding on an existing stream")
		}
		if i == 2 && err != nil {
			t.Error("other server stream closed on generation swap", err)
		}
		if i == 1 && err != nil {
			t.Error("same server stream closed on hot revoke", err)
		}
	}
	if c, err := peerEcho(paths[0], port, 2*time.Second); err == nil {
		c.Close()
		t.Fatal("revoked peer still forwards")
	}
	if c, err := peerEcho(paths[1], port, 4*time.Second); err != nil {
		t.Fatal("other peer unavailable", err)
	} else {
		c.Close()
	}
	if c, err := peerEcho(paths[2], port, 4*time.Second); err != nil {
		t.Fatal("other server unavailable", err)
	} else {
		c.Close()
	}
	// Model a rejected document PUT followed by an unconfirmed Stop and
	// loss of the Node process. The live generation still forwards traffic.
	active, err := readBlazeProfileJournal(base)
	if err != nil {
		t.Fatal(err)
	}
	live, err := m.Runtime(ctx)
	if err != nil {
		t.Fatal(err)
	}
	failed := pendingDocument(active, 2, hashBlazeReplacementBytes([]byte("rejected")), live)
	failed.Status, failed.ErrorCode = "error", "profile_rejected"
	if err := saveBlazeProfileJournal(base, failed); err != nil {
		t.Fatal(err)
	}
	state, err := readBlazeState(dir)
	if err != nil {
		t.Fatal(err)
	}
	state.Status, state.ResultStatus, state.LastGeneration = "unknown", "error", 2
	if err := saveBlazeState(dir, state); err != nil {
		t.Fatal(err)
	}
	restarted := &blazeCoreDriver{engine: d.engine, stateDir: dir}
	watch, cancel := context.WithCancel(ctx)
	defer cancel()
	go restarted.watchPeerLeases(watch)
	for deadline := time.Now().Add(6 * time.Second); ; time.Sleep(50 * time.Millisecond) {
		record, err := readBlazeProfileJournal(base)
		if err == nil && !record.PeerActive && !record.PeerPending && record.NativeGeneration == *live.Generation {
			if record.Status != "error" || record.Hash != failed.Hash {
				t.Fatal("failed profile was promoted")
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("watchdog left peers on the old child", err)
		}
	}
	if c, err := peerEcho(paths[1], port, 2*time.Second); err == nil {
		c.Close()
		t.Fatal("expired peer still forwards")
	}
	servers, err := m.peerDirectory(ctx, rt)
	if err != nil || len(servers) != 2 {
		t.Fatal("directory unreadable", err)
	}
	for _, server := range servers {
		snapshot, err := m.peerState(ctx, rt, server.ID, nil)
		want := 0
		if server.Tag == "red" {
			want = 1
		}
		if err != nil || len(snapshot.Peers) != want {
			t.Fatal("unexpected static peer count after expiry", err)
		}
	}
	stored, err := readReplacementConfig(base)
	if err != nil || hashBlazeReplacementBytes(stored) != j.Hash {
		t.Fatal("changed the operator document")
	}
}
