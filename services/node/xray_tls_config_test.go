package main

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
)

func TestXrayPrivateConfigPreservesSlotsWithoutPersistingPEM(t *testing.T) {
	dir := t.TempDir()
	cert, key, _ := blazeTestCertificate(t)
	input, err := json.Marshal(map[string]any{"inbounds": []any{map[string]any{
		"tag": "tls", "streamSettings": map[string]any{"security": "tls", "tlsSettings": map[string]any{
			"certificates": []any{
				map[string]any{"certificateFile": "/existing/cert.pem", "keyFile": "/existing/private.key"},
				map[string]any{"certificate": strings.Split(strings.TrimSpace(cert), "\n"),
					"key": strings.Split(strings.TrimSpace(key), "\n"), "ocspStapling": 90},
			},
		}},
	}}})
	if err != nil {
		t.Fatal(err)
	}
	secured, err := privateXrayConfig(dir, input, installXrayTLS)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(secured, []byte("BEGIN")) || !bytes.Contains(secured, []byte("/existing/private.key")) ||
		!bytes.Contains(secured, []byte("material-")) || !bytes.Contains(secured, []byte("ocspStapling")) {
		t.Fatal("private key retained or certificate metadata lost")
	}
	if err := saveXrayState(dir, xrayLocalState{Config: secured}); err != nil {
		t.Fatal(err)
	}
	saved, err := readXrayState(dir)
	if err != nil || bytes.Contains(saved.Config, []byte("BEGIN")) || !sameJSON(saved.Config, secured) {
		t.Fatal("saved Xray state contains PEM or lost certificate references")
	}
	verified, err := privateXrayConfig(dir, input, verifyExistingXrayTLS)
	if err != nil || !sameJSON(secured, verified) {
		t.Fatal("subscription sync cannot verify unchanged certificate")
	}
}

func TestXrayRejectsInlineKeyWithoutInlineCertificate(t *testing.T) {
	raw := json.RawMessage(`{"inbounds":[{"streamSettings":{"tlsSettings":{"certificates":[
		{"certificateFile":"example.pem","key":["private"]}
	]}}}]}`)
	if _, err := privateXrayConfig(t.TempDir(), raw, installXrayTLS); err == nil {
		t.Fatal("an unpaired private key would remain in the saved config")
	}
}

func TestXrayEnableAcceptsRenewalButRejectsListenerChanges(t *testing.T) {
	dir := t.TempDir()
	build := func(port int) json.RawMessage {
		cert, key, _ := blazeTestCertificate(t)
		raw, err := json.Marshal(map[string]any{"inbounds": []any{map[string]any{
			"tag": "tls", "port": port, "protocol": "vless", "streamSettings": map[string]any{"security": "tls", "tlsSettings": map[string]any{
				"certificates": []any{map[string]any{"certificate": cert, "key": key}},
			}},
		}}, "outbounds": []any{map[string]any{"protocol": "freedom"}}})
		if err != nil {
			t.Fatal(err)
		}
		secured, err := privateXrayConfig(dir, raw, installXrayTLS)
		if err != nil {
			t.Fatal(err)
		}
		return secured
	}
	old := build(443)
	runtime, err := injectXrayControlAPI(old, xrayControlSocket)
	if err != nil {
		t.Fatal(err)
	}
	path, err := privateXrayFile(dir, "config.json")
	if err != nil || writePrivateFile(path, runtime) != nil {
		t.Fatal("missing active config")
	}
	renewed := build(443)
	if sameJSON(old, renewed) {
		t.Fatal("fixture did not renew")
	}
	if _, err := xrayEnableCandidate(path, old, xrayDesired{Config: renewed}); err != nil {
		t.Fatal(err)
	}
	if _, err := xrayEnableCandidate(path, old, xrayDesired{Config: build(8443)}); err == nil {
		t.Fatal("accepted a port change")
	}
}

func TestXrayUpgradeMatchesPreviouslyInjectedTLS(t *testing.T) {
	dir := t.TempDir()
	path, err := privateXrayFile(dir, "config.json")
	if err != nil {
		t.Fatal(err)
	}
	cert, key, _ := blazeTestCertificate(t)
	fixture := func(subject string, pair bool) json.RawMessage {
		settings := map[string]any{}
		if pair {
			settings["certificates"] = []any{map[string]any{"certificate": cert, "key": key}}
		}
		stream, err := json.Marshal(map[string]any{"security": "tls", "tlsSettings": settings})
		if err != nil {
			t.Fatal(err)
		}
		raw := syncFixture(syncClient(subject))
		return bytes.Replace(raw, []byte(`"tag":"leased"`), []byte(`"tag":"leased","streamSettings":`+string(stream)), 1)
	}
	installed, err := privateXrayConfig(dir, fixture(syncSubjectA, true), installXrayTLS)
	if err != nil {
		t.Fatal(err)
	}
	active, err := materializeXrayControl(installed, xrayControlSocket, false)
	if err != nil || writePrivateFile(path, active) != nil {
		t.Fatal("cannot create installed runtime")
	}
	next, err := privateXrayConfig(dir, fixture(syncSubjectB, true), verifyExistingXrayTLS)
	if err != nil {
		t.Fatal(err)
	}
	old := xrayLocalState{Status: "running", ImageVersion: "26.10.21", Config: fixture(syncSubjectA, false)}
	desired := xrayDesired{ImageVersion: old.ImageVersion, Config: next, ManagedInboundTags: []string{"leased"}}
	driver := xrayCoreDriver{stateDir: dir}
	candidate, _, _, err := driver.syncRuntimeCandidate(path, old, desired)
	if err != nil || bytes.Contains(candidate, []byte("statsUserOnline")) {
		t.Fatalf("sync failed on upgraded TLS binding: %v", err)
	}
	live, err := liveXrayCandidate(path, next, xrayControlSocket)
	if err != nil || !sameJSON(candidate, live) {
		t.Fatal("reconfigure changed installed policy")
	}
	if _, err := xrayEnableCandidate(path, old.Config, desired); err != nil {
		t.Fatal(err)
	}
	drift := bytes.Replace(active, []byte("18443"), []byte("18444"), 1)
	if err := writePrivateFile(path, drift); err != nil {
		t.Fatal(err)
	}
	if _, err := xrayEnableCandidate(path, old.Config, desired); err == nil {
		t.Fatal("accepted a different port")
	}
}
