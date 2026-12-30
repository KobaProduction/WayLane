package main

import (
	"encoding/json"
	"testing"
)

func TestManagedSitePeer(t *testing.T) {
	_, public := testPeerKeys(t)
	raw := []byte(`{"inbounds":{"wg":{"listen":"0.0.0.0:51820","protocol":{"type":"wireguard","traffic":"raw_ip","addresses":["10.0.0.1/24"],"peers":[]}}}}`)
	servers := []peerServer{{ID: "server", Tag: "wg", Protocol: "wireguard", Traffic: "raw_ip"}}
	p := blazePeer{Public: public, Inbound: "wg", Addresses: []string{"10.0.0.2/32", "192.168.3.0/24", "10.10.3.0/24"},
		peerLabels: peerLabels{Subject: "12345678-1234-4111-8111-123456789012", Device: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", Peer: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"},
		Site:       &peerSite{Endpoint: "192.0.2.1:51822", Keepalive: 21}}
	targets, err := peerTargets(raw, servers, peerOwners{}, []blazePeer{p})
	if err != nil || len(targets) != 1 {
		t.Fatal(err)
	}
	if _, err := targets[0].diff(peerSnapshot{Traffic: "tcp_udp"}); err != errBlazeConflict {
		t.Fatal("snapshot traffic mismatch accepted")
	}
	servers[0].Traffic = ""
	if _, err := peerTargets(raw, servers, peerOwners{}, []blazePeer{p}); err != errBlazeConflict {
		t.Fatal("legacy directory accepted a raw IP site")
	}
	servers[0].Traffic = "raw_ip"
	delta, err := targets[0].diff(peerSnapshot{Traffic: "raw_ip"})
	if err != nil || len(delta.Upsert) != 1 {
		t.Fatal(err)
	}
	entry := delta.Upsert[0]
	if entry.Endpoint != p.Site.Endpoint || entry.Keepalive != 21 || len(entry.Addresses) != 3 || entry.peerLabels != p.peerLabels {
		t.Fatal("missing peer options")
	}
	encoded, _ := json.Marshal(entry)
	var record peerRecord
	if json.Unmarshal(encoded, &record) != nil {
		t.Fatal("invalid peer payload")
	}
	target := targets[0]
	target.owned = target.keys()
	snapshot := peerSnapshot{Traffic: "raw_ip", Peers: []peerRecord{record}}
	if delta, err := target.diff(snapshot); err != nil || !delta.empty() {
		t.Fatal("unexpected renewal")
	}
	target.want = nil
	if delta, err := target.diff(snapshot); err != nil || len(delta.Revoke) != 1 || delta.Revoke[0] != public {
		t.Fatal("missing revoke")
	}
	for _, route := range []string{"0.0.0.0/0", "10.0.0.0/24", "192.168.3.0/25", "192.168.1.1/24", "8.8.8.0/24", "172.16.0.0/8"} {
		bad := p
		bad.Addresses = []string{"10.0.0.2/32", "192.168.3.0/24", route}
		if _, err := peerTargets(raw, servers, peerOwners{}, []blazePeer{bad}); err == nil {
			t.Fatal("unexpected route", route)
		}
	}
	p.Site = nil
	if _, err := peerTargets(raw, servers, peerOwners{}, []blazePeer{p}); err == nil {
		t.Fatal("ordinary peers cannot delegate prefixes")
	}
}
