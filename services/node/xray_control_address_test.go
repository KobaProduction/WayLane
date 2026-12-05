package main

import (
	"context"
	"encoding/json"
	"testing"
)

func TestXrayControlAddressRuntimeAndLegacyCompatibility(t *testing.T) {
	dir := t.TempDir()
	if _, err := runtimeXrayControlAddress(dir); err == nil {
		t.Fatal("missing runtime config was accepted")
	}
	path, err := privateXrayFile(dir, "config.json")
	if err != nil {
		t.Fatal(err)
	}
	for _, address := range []string{legacyXrayControlListen, xrayControlSocket} {
		raw, err := injectXrayControlAPI(json.RawMessage(`{"inbounds":[{}],"outbounds":[{}]}`), address)
		if err != nil {
			t.Fatal(err)
		}
		if err := writePrivateFile(path, raw); err != nil {
			t.Fatal(err)
		}
		got, err := runtimeXrayControlAddress(dir)
		if err != nil || got != address {
			t.Fatalf("runtime endpoint was not retained: %q %v", got, err)
		}
		other := legacyXrayControlListen
		if address == other {
			other = xrayControlSocket
		}
		if _, err := injectXrayControlAPI(raw, other); err == nil {
			t.Fatal("Panel override of reserved endpoint accepted")
		}
	}
	if xrayControlTarget(xrayControlSocket) != "unix:"+xrayControlSocket || xrayControlTarget(legacyXrayControlListen) != legacyXrayControlListen {
		t.Fatal("CLI endpoint mismatch")
	}
	for _, bad := range []string{"0.0.0.0:10085", "localhost:10085", "127.0.0.1:37521", "/tmp/foreign.sock", "unix:" + xrayControlSocket, ""} {
		if _, err := injectXrayControlAPI(json.RawMessage(`{}`), bad); err == nil {
			t.Fatalf("invalid control endpoint accepted: %s", bad)
		}
	}
	if err := writePrivateFile(path, []byte(`{"api":{"tag":"waylane-agent-control","listen":"/run/waylane-xray/control.sock","services":["StatsService"]}}`)); err != nil {
		t.Fatal(err)
	}
	if _, err := runtimeXrayControlAddress(dir); err == nil {
		t.Fatal("foreign API service set accepted")
	}
}

func TestXrayTrafficSkipsDuringCoreMutation(t *testing.T) {
	d := &xrayCoreDriver{stateDir: t.TempDir()}
	d.mu.Lock()
	defer d.mu.Unlock()
	traffic, err := d.readTraffic(context.Background())
	if err != nil || traffic != nil {
		t.Fatalf("traffic query was not skipped: %v", err)
	}
}
