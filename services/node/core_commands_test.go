package main

import (
	"context"
	"encoding/json"
	"net"
	"strings"
	"testing"
)

func TestCoreLogWhitelist(t *testing.T) {
	input := "2026-12-19T10:11:12.123456Z [Warning] rejected tcp:127.0.0.1 email:secret password\n"
	events := parseCoreLog(strings.Repeat(input, 80))
	raw, _ := json.Marshal(events)
	if len(events) != 60 || strings.Contains(string(raw), "secret") || strings.Contains(string(raw), "127.") ||
		!strings.Contains(string(raw), "warning") || !strings.Contains(string(raw), "rejected") {
		t.Fatalf("invalid events: %d", len(events))
	}
}

func TestRuntimeRejectsForeignReleaseBeforeDocker(t *testing.T) {
	d := &xrayCoreDriver{stateDir: t.TempDir()}
	req := coreCommand{Request: json.RawMessage(`{"image":"docker.io/foreign:latest","version":"26.10.31"}`)}
	if d.installXray(context.Background(), xrayReleaseRuntime{}, 1, req, map[string]any{}) != errCoreCommand {
		t.Fatal("unapproved image")
	}
	if validXrayConfig(json.RawMessage(xrayBootstrap)) == nil {
		t.Fatal("bootstrap allowed as a regular user configuration")
	}
	if _, err := injectXrayControlAPI(json.RawMessage(xrayBootstrap), xrayControlSocket); err != nil {
		t.Fatal(err)
	}
}

func TestAddressHeartbeat(t *testing.T) {
	old := currentAddresses.Swap(&publicAddresses{ipv4: "1.1.1.1"})
	defer currentAddresses.Store(old)
	result := map[string]any{}
	addPublicAddresses(result)
	if result["reported_ipv4"] != "1.1.1.1" || result["reported_ipv6"] != nil {
		t.Fatal("incorrect address projection")
	}
}

func TestPrivateAddresses(t *testing.T) {
	var addresses []net.Addr
	for _, str := range []string{"127.0.0.1", "10.2.3.4", "192.168.65.3", "10.2.3.4", "fd00:1::1", "fe80::a", "1.1.1.1"} {
		addresses = append(addresses, &net.IPNet{IP: net.ParseIP(str)})
	}
	if got := strings.Join(privateAddresses(addresses), ","); got != "10.2.3.4,192.168.65.3,fd00:1::1" {
		t.Fatal(got)
	}
}
