package main

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func nativeTestEntries(t *testing.T) []map[string]any {
	t.Helper()
	var entries []map[string]any
	if err := json.Unmarshal([]byte(`[
      {"name":"synthetic-xhttp","address":"127.0.0.1:30001","transport":"tcp",
       "protocol":{"type":"xhttp","path":"/synthetic","mode":"packet-up",
         "protocol":{"type":"vless","managed_users":true,"udp_enabled":true}},
       "rules":[{"conditions":{"ip_cidr":["127.0.0.0/8"]},"action":"block"},
         {"conditions":{"any_destination":true},"action":"allow","client_chain":{"protocol":{"type":"direct"}}}]},
      {"name":"synthetic-mixed","address":"127.0.0.1:30002","transport":"tcp",
       "protocol":{"type":"mixed","username":"fixture","password":"fixture-password","udp_enabled":false},
       "rules":[{"conditions":{"any_destination":true},"action":"block"}]}
    ]`), &entries); err != nil {
		t.Fatal(err)
	}
	return entries
}

func TestBlazeNativeProfileValidation(t *testing.T) {
	for name, mutate := range map[string]func([]map[string]any){
		"management":          func(v []map[string]any) { v[0]["clash_api_path"] = "/tmp/admin.sock" },
		"public bind":         func(v []map[string]any) { v[0]["address"] = "0.0.0.0:30001" },
		"local proxy exposed": func(v []map[string]any) { v[1]["address"] = "10.0.0.1:30002" },
		"reserved name":       func(v []map[string]any) { v[0]["name"] = "waylane-blazecore-pilot" },
		"duplicate port":      func(v []map[string]any) { v[1]["address"] = "127.0.0.1:30001" },
		"static vless":        func(v []map[string]any) { nativeMap(nativeMap(v[0]["protocol"])["protocol"])["user_id"] = testSubjectA },
		"missing auth":        func(v []map[string]any) { delete(nativeMap(v[1]["protocol"]), "password") },
		"rule source": func(v []map[string]any) {
			nativeMap(v[0]["rules"].([]any)[0])["conditions"] = map[string]any{"path": "/etc/passwd"}
		},
		"missing terminal rule": func(v []map[string]any) { v[0]["rules"] = v[0]["rules"].([]any)[:1] },
	} {
		t.Run(name, func(t *testing.T) {
			v := nativeTestEntries(t)
			mutate(v)
			if validateBlazeNative(v, nil) == nil {
				t.Fatal("unsafe graph accepted")
			}
		})
	}
	v := nativeTestEntries(t)
	if err := validateBlazeNative(v, map[string]int{"vless": 18443}); err != nil {
		t.Fatal(err)
	}
	if validateBlazeNative(v, map[string]int{"vless": 30001}) == nil {
		t.Fatal("TLS port collision accepted")
	}
}

func TestBlazeNativeExtendedGraph(t *testing.T) {
	group := map[string]any{
		"client_group": "synthetic-balance", "type": "round-robin",
		"client_chains": []any{map[string]any{"chain": []any{map[string]any{
			"address": "edge.example.org:443",
			"protocol": map[string]any{
				"type": "reality", "public_key": "synthetic-public-key",
				"sni_hostname": "edge.example.org",
				"protocol":     map[string]any{"type": "vless", "user_id": "550e8400-e29b-41d4-a716-446655440000"},
			},
		}}}},
	}
	pem := map[string]any{"pem": "synthetic-cert", "data": "synthetic-inline-pem"}
	reality := map[string]any{
		"name": "synthetic-reality", "address": "0.0.0.0:12346",
		"protocol": map[string]any{"type": "tls", "reality_targets": map[string]any{
			"example.org": map[string]any{"private_key": "synthetic-private-key",
				"short_ids": []any{"01020304"}, "dest": "example.org:443",
				"protocol": map[string]any{"type": "vless", "user_id": "550e8400-e29b-41d4-a716-446655440000"}},
		}},
	}
	hysteria := map[string]any{
		"name": "synthetic-hysteria2", "address": "0.0.0.0:12347",
		"transport": "quic", "quic_settings": map[string]any{"cert": "synthetic-cert", "key": "synthetic-cert"},
		"protocol": map[string]any{"type": "hysteria2", "password": "synthetic-password"},
	}
	wireguard := map[string]any{
		"name": "synthetic-wireguard", "address": "0.0.0.0:51820",
		"protocol": map[string]any{"type": "wireguard", "traffic": "raw_ip",
			"peers": []any{map[string]any{"public_key": "synthetic-public-key", "allowed_ips": []any{"10.77.0.2/32"}}}},
		"rules": []any{map[string]any{"masks": "10.77.0.0/24", "action": "allow"}},
	}
	entries := []map[string]any{group, pem, reality, hysteria, wireguard}
	if err := validateBlazeNative(entries, nil); err != nil {
		t.Fatal("native graph rejected", err)
	}
	bad := []map[string]any{group, pem, reality, hysteria,
		{"name": "overlap", "address": "0.0.0.0:12347", "protocol": wireguard["protocol"]}}
	if validateBlazeNative(bad, nil) == nil {
		t.Fatal("UDP collision between QUIC and WireGuard was accepted")
	}
	if validateBlazeNative(entries, map[string]int{"vless": 12346}) == nil {
		t.Fatal("managed TCP listener collision was accepted")
	}
	invalidPEM := []map[string]any{{"pem": "synthetic-cert", "data": "synthetic", "path": "/etc/shadow"}}
	if validateBlazeNative(invalidPEM, nil) == nil {
		t.Fatal("filesystem-backed PEM was accepted")
	}
	rogue := []map[string]any{{"name": "rogue-tun", "device_name": "wg-host", "stack": "raw_ip"}}
	if validateBlazeNative(rogue, nil) == nil {
		t.Fatal("host TUN ownership escaped native editor")
	}
	viaGroup := nativeTestEntries(t)
	viaGroup[0]["rules"] = []any{
		map[string]any{"conditions": map[string]any{"any_destination": true},
			"action": "allow", "client_chain": "synthetic-balance"},
	}
	if err := validateBlazeNative(append(viaGroup, group), nil); err != nil {
		t.Fatal("named group rule rejected", err)
	}
}

func TestBlazeNativeProfileMaterialize(t *testing.T) {
	binary := os.Getenv("BLAZECORE_TEST_BINARY")
	if binary == "" {
		t.Skip("verified Stable binary required")
	}
	cert, key, _ := blazeTestCertificate(t)
	host := blazeTestHostname
	p, err := decodeBlazeProfile(blazeProfileMessage(t, 1, &host, map[string]int{"vless": 18443}, cert, key))
	if err != nil {
		t.Fatal(err)
	}
	p.NativeEntries = nativeTestEntries(t)
	secret, err := newBlazeSecret()
	if err != nil {
		t.Fatal(err)
	}
	raw, err := materializeBlazeProfile(p, secret)
	if err != nil {
		t.Fatal(err)
	}
	dir, err := os.MkdirTemp("", "bc-native-check-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	raw = []byte(strings.ReplaceAll(strings.ReplaceAll(string(raw), blazeContainerSocketDir, dir), "0.0.0.0:", "127.0.0.1:"))
	config := filepath.Join(dir, "config.json")
	if err = writeBlazePrivate(config, raw); err != nil {
		t.Fatal(err)
	}
	if err = exec.Command(binary, "check", config).Run(); err != nil {
		t.Fatal("native graph rejected", err)
	}
}

func TestBlazeNativeOnlyWithoutTLSProfile(t *testing.T) {
	entries := nativeTestEntries(t)
	encodedEntries := make([]any, len(entries))
	for i, entry := range entries {
		encodedEntries[i] = entry
	}
	wire := map[string]any{"revision": float64(1), "ports": map[string]any{},
		"host": nil, "native_entries": encodedEntries}
	message, err := newControlMessage(testSubjectA, blazeProfileKind, blazeCoreID, 1, wire)
	if err != nil {
		t.Fatal(err)
	}
	message.Operation = "reload"
	profile, err := decodeBlazeProfile(message)
	if err != nil {
		t.Fatal("native-only profile rejected", err)
	}
	if len(profile.NativeEntries) != len(entries) {
		t.Fatal("native-only entries lost")
	}
	secret, err := newBlazeSecret()
	if err != nil {
		t.Fatal(err)
	}
	raw, err := materializeBlazeProfile(profile, secret)
	if err != nil {
		t.Fatal(err)
	}
	var materialized []map[string]any
	if err := json.Unmarshal(raw, &materialized); err != nil {
		t.Fatal(err)
	}
	found := 0
	for _, entry := range materialized {
		if entry["name"] == "synthetic-xhttp" || entry["name"] == "synthetic-mixed" {
			found++
		}
	}
	if found != len(entries) {
		t.Fatal("native-only listeners missing from materialized config")
	}
	wire["native_entries"] = []any{}
	cleared, err := newControlMessage(testSubjectA, blazeProfileKind, blazeCoreID, 1, wire)
	if err != nil {
		t.Fatal(err)
	}
	cleared.Operation = "reload"
	p, err := decodeBlazeProfile(cleared)
	if err != nil || p.NativeEntries == nil || len(p.NativeEntries) != 0 {
		t.Fatal("explicit native-only clear was not preserved")
	}
}

// Older external VLESS issuers use canonical UUID bytes without RFC 4122
// variant markers. Those UUIDs must be preserved, not re-issued during an
// Xray -> BlazeCore one-time operator cutover.
func TestBlazeNativeOutboundVLESSCanonicalLegacyUUID(t *testing.T) {
	legacy := "11111111-2222-3333-0123-444444444444"
	modern := "11111111-2222-4333-8123-444444444444"
	for _, id := range []string{legacy, modern} {
		client := map[string]any{"type": "vless", "user_id": id}
		if !nativeClientVless(client) {
			t.Fatalf("canonical outbound VLESS UUID rejected: %q", id)
		}
		chain := map[string]any{
			"address": "192.0.2.1:443",
			"protocol": map[string]any{
				"type": "reality", "public_key": "synthetic", "sni_hostname": "example.org",
				"protocol": client,
			},
		}
		if !nativeChain(chain) {
			t.Fatalf("outbound REALITY/VLESS chain rejected: %q", id)
		}
		transport := map[string]any{"type": "xhttp", "path": "/synthetic", "mode": "packet-up", "protocol": client}
		chain["protocol"].(map[string]any)["protocol"] = transport
		if !nativeChain(chain) {
			t.Fatalf("outbound REALITY/XHTTP/VLESS chain rejected: %q", id)
		}
	}
	for _, invalid := range []string{"", "00000000-0000-0000-0000-000000000000", "11111111-2222-3333-0123-44444444444", "11111111-2222-3333-xxxx-444444444444", "../../etc/shadow"} {
		if validBlazeNativeClientUUID(invalid) {
			t.Fatalf("malformed outbound VLESS UUID accepted: %q", invalid)
		}
	}
	if blazeUUID.MatchString(legacy) {
		t.Fatal("external UUID relaxed the internal UUIDv4 invariant")
	}
}
