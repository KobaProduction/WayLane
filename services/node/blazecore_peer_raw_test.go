package main

import (
	"context"
	"fmt"
	"os"
	"testing"
	"time"
)

func TestBlazeRawIPManagedSite(t *testing.T) {
	if os.Getenv("BLAZECORE_TEST_BINARY") == "" {
		t.Skip("requires verified BlazeCore image binary")
	}
	dir, secret, doc := peerTestDocument(t)
	var peers []blazePeer
	var clients []string
	for i, tag := range []string{"west", "east"} {
		port := peerTestPort(t)
		private, public := testPeerKeys(t)
		ip := fmt.Sprintf("10.%d.0.3/32", 77+i)
		source := ip
		var awg map[string]any
		if i == 0 {
			// Model a forwarded packet from a host behind the WireGuard router.
			source = "192.168.3.15/32"
		} else {
			awg = map[string]any{"version": "3.1", "s1": 12, "s2": 24, "h1": 101, "h2": 201, "h3": 301, "h4": 401}
		}
		peer, path := peerClient(t, dir, tag, port, public, awg, source)
		peer.Addresses = []string{ip}
		peer.peerLabels = peerLabels{testSubjectA, fmt.Sprintf("%032x", i+1), fmt.Sprintf("%032x", i+11)}
		peer.Site = &peerSite{Keepalive: 21, Revision: 1}
		peers = append(peers, peer)
		clients = append(clients, path)
		listener := map[string]any{
			"listen": fmt.Sprintf("127.0.0.1:%d", port), "transport": "udp", "routing": "waylane-direct",
			"protocol": map[string]any{
				"type": "wireguard", "traffic": "raw_ip", "backend": "require_userspace", "wireguard_name": tag,
				"private_key": private, "addresses": []string{fmt.Sprintf("10.%d.0.1/24", 77+i)}, "peers": []any{},
			},
		}
		if awg != nil {
			nativeMap(listener["protocol"])["amnezia"] = awg
		}
		nativeMap(doc["inbounds"])[tag] = listener
	}
	peers[0].Addresses = append(peers[0].Addresses, "192.168.3.0/24", "10.10.3.0/24")
	core := launchPeerTestCore(t, dir, secret, doc)
	ctx := context.Background()
	caps, err := core.management.peerCapabilities(ctx)
	if err != nil || caps.RawIP != 1 {
		t.Fatal("no raw IP management", err)
	}
	legacy := caps
	legacy.RawIP = 0
	if err := core.driver.syncHotPeers(ctx, core.driver.peerBase(1), core.management, core.runtime, core.journal, peers, legacy); err != errBlazeUnsupported {
		t.Fatal("accepted raw IP peers without core support", err)
	}
	generation := *core.runtime.Generation
	if core.sync(peers, testSubjectA) != generation {
		t.Fatal("adding sites reloaded the core")
	}
	// A TCP SYN passes through the raw router even when the destination
	// tunnel has no listener. Prime both endpoints, then send both ways.
	targets := [][4]byte{{10, 78, 0, 3}, {192, 168, 3, 15}}
	for _, i := range []int{0, 1, 0, 1} {
		if c, _ := peerConnect(clients[i], targets[i], 9012, 350*time.Millisecond); c != nil {
			c.Close()
		}
	}
	_, report, err := core.driver.ReadAccess(ctx)
	rows, _ := report["peer_usage"].([]any)
	if err != nil || len(rows) != len(peers) {
		t.Fatalf("missing site usage %v %v", rows, err)
	}
	seen := make(map[any]bool)
	for _, sample := range rows {
		row := sample.([]any)
		if seen[row[0]] || row[2] == "0" || row[3] == "0" {
			t.Fatalf("missing bidirectional traffic %v", rows)
		}
		seen[row[0]] = true
		t.Logf("managed site %s up %s down %s", row[0], row[2], row[3])
	}
	peers[0].Site = &peerSite{Revision: 2, Keepalive: 15}
	peers[0].Addresses = peers[0].Addresses[:2]
	if core.sync(peers, testSubjectB) != generation || core.sync(peers[1:], testSubjectA) != generation {
		t.Fatal("site edit or withdrawal reloaded the core")
	}
	servers, err := core.management.peerDirectory(ctx, core.runtime)
	if err != nil || len(servers) != 2 {
		t.Fatal("missing raw IP servers", err)
	}
	for _, server := range servers {
		snap, err := core.management.peerState(ctx, core.runtime, server.ID, nil)
		if err != nil || server.Tag == "west" && len(snap.Peers) != 0 || server.Tag == "east" && len(snap.Peers) != 1 {
			t.Fatal("incorrect site withdrawal", server.Tag, err)
		}
	}
}
