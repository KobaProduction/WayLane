package main

import (
	"encoding/json"
	"testing"
)

func TestBlazeDocumentResourceBoundary(t *testing.T) {
	var doc map[string]any
	if err := json.Unmarshal([]byte(`{"version":1,"dns":{"office":{"future_option":true}},
        "groups":{"edge":{"type":"future_strategy"}},"outbounds":{"exit":{"type":"direct","future_option":2}}}`), &doc); err != nil {
		t.Fatal(err)
	}
	if err := validateBlazeDocument(doc, nil, nil); err != nil {
		t.Fatal("operator options must reach native preflight", err)
	}
	merged, err := mergeBlazeDocument(map[string]any{}, doc)
	if err != nil || !json.Valid(merged) {
		t.Fatal("invalid merge", err)
	}
	var result map[string]any
	if json.Unmarshal(merged, &result) != nil || nativeMap(nativeMap(result["outbounds"])["exit"])["future_option"] != float64(2) {
		t.Fatal("lost operator options")
	}
	for _, raw := range []string{
		`{"management":{}}`,
		`{"outbounds":{"waylane-private":{"type":"direct"}}}`,
		`{"groups":{"edge":{"options":[{"file_path":"/tmp/key"}]}}}`,
		`{"certificates":{"mine":{"type":"file","path":"/tmp/cert"}}}`,
		`{"outbounds":{"exit":{"managed_users":true}}}`,
		`{"inbounds":{"proxy":{"listen":"0.0.0.0:8090","protocol":{"type":"http"}}}}`,
		`{"inbounds":{"proxy":{"listen":"127.0.0.1:8080","protocol":{"type":"http"}}}}`,
		`{"inbounds":{"proxy":{"listen":"127.0.0.1:08080","protocol":{"type":"http"}}}}`,
	} {
		item := map[string]any{"version": float64(1)}
		if err := json.Unmarshal([]byte(raw), &item); err != nil {
			t.Fatal(err)
		}
		if validateBlazeDocument(item, map[string]int{"managed": 8080}, nil) == nil {
			t.Errorf("resource boundary accepted %s", raw)
		}
	}
}

func TestBlazeDNSRegistryNamesAreNotControlFields(t *testing.T) {
	group := map[string]any{"servers": []any{"system"}}
	dns := map[string]any{
		"groups":  map[string]any{"management": group},
		"default": map[string]any{"servers": []any{"management"}},
	}
	doc := map[string]any{"version": float64(1), "dns": dns}
	if err := validateBlazeDocument(doc, nil, nil); err != nil {
		t.Fatal("valid DNS group name rejected", err)
	}
	group["management"] = map[string]any{"file_path": "/tmp/key"}
	if validateBlazeDocument(doc, nil, nil) == nil {
		t.Fatal("accepted protected field inside DNS group")
	}
}

func TestBlazeDocumentSocketOwnership(t *testing.T) {
	sockets := map[string]bool{}
	for _, test := range []struct {
		kind, transport, listen string
		accepted                bool
	}{
		{"wireguard", "", "0.0.0.0:51820", true},
		{"tls", "tcp", "0.0.0.0:51820", true},
		{"tuic", "quic", "[::]:51820", false},
		{"http", "tcp", "127.0.0.1:51820", false},
		{"tun", "", "127.0.0.1:5000", false},
		{"vless", "tcp", "127.0.0.1:80", false},
		{"mixed", "tcp", "127.0.0.1:5000", false},
		{"http", "tcp", "127.0.0.1:5000", true},
	} {
		item := map[string]any{"listen": test.listen, "transport": test.transport, "protocol": map[string]any{"type": test.kind, "future_option": true}}
		if test.kind == "http" {
			item["protocol"] = map[string]any{"type": "http", "username": "test", "password": "test"}
		}
		if documentListener(item, sockets, nil) != test.accepted {
			t.Errorf("wrong socket decision for %s on %s", test.kind, test.listen)
		}
	}
}

func TestBlazePeerDirectoryEvolution(t *testing.T) {
	m, replies := counterFixture(t)
	generation := uint64(1)
	rt := blazeRuntimeSnapshot{Epoch: testSubjectA, Generation: &generation}
	prefix := `{"epoch":"` + testSubjectA + `","generation":1,"new_metadata":{} ,`
	directory := prefix + `"servers":[{"server_id":"server","protocol":"wireguard","tag":"wg","traffic":"raw_ip","revision":1,"optional":true}]}`
	replies <- directory
	servers, err := m.peerDirectory(t.Context(), rt)
	if err != nil || len(servers) != 1 || servers[0].Tag != "wg" {
		t.Fatal("additive runtime fields broke directory", err)
	}
	replies <- prefix + `"server_id":"server","revision":1,"peers":[]}`
	if _, err := m.peerState(t.Context(), rt, "server", nil); err != nil {
		t.Fatal(err)
	}
	for _, invalid := range []string{"null", directory + " {}", prefix + `"servers":null}`, prefix + `"servers":[{"tag":"wg"}]}`} {
		replies <- invalid
		if _, err := m.peerDirectory(t.Context(), rt); err == nil {
			t.Fatal("invalid directory accepted")
		}
	}
	generation++
	replies <- directory
	if _, err := m.peerDirectory(t.Context(), rt); err != errBlazeConflict {
		t.Fatal("accepted stale directory", err)
	}
}
