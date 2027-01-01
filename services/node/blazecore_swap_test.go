package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func TestBlazeSwapPlanAndConfirmation(t *testing.T) {
	dir, err := os.MkdirTemp("", "bc-swap-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	secret, err := newBlazeSecret()
	if err != nil {
		t.Fatal(err)
	}
	stateDir := privateBlazeTestState(t)
	base := filepath.Join(stateDir, "blazecore", "g-1")
	configDir := filepath.Join(base, "config")
	active := filepath.Join(configDir, "config.json")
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
	writes, reloads := 0, 0
	behavior := "legacy"
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if r.Header.Get("Authorization") != "Bearer "+secret {
			w.WriteHeader(401)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		reply := json.NewEncoder(w)
		switch r.Method + " " + r.URL.Path {
		case "GET /v1/runtime":
			_ = reply.Encode(map[string]any{"epoch": testSubjectB, "generation": generation, "ready": true})
		case "GET /v1/runtime/capabilities":
			if behavior == "legacy" {
				w.WriteHeader(404)
				return
			}
			caps := map[string]any{"replace": true, "preview": behavior != "partial", "validate": true, "additional": 1}
			if behavior == "supported" {
				caps["proxy_users"] = 1
			}
			_ = reply.Encode(caps)
		case "POST /v1/runtime/config/preview", "PUT /v1/runtime/config":
			var body blazeSwapRequest
			if json.NewDecoder(r.Body).Decode(&body) != nil || body.Epoch != testSubjectB || body.Generation != generation ||
				body.Config["management"] != nil || body.Config["inbounds"] == nil {
				t.Error("invalid swap payload")
				w.WriteHeader(400)
				return
			}
			if r.Method == "POST" {
				switch behavior {
				case "restart":
					w.WriteHeader(422)
					_ = reply.Encode(map[string]any{"status": "restart_required", "fields": []string{"/private"}})
				case "stale":
					w.WriteHeader(409)
				case "unavailable":
					w.WriteHeader(503)
				default:
					_ = reply.Encode(map[string]any{"epoch": testSubjectB, "generation": generation, "valid": true,
						"changed_sections": []string{"inbounds"}, "unchanged": false})
				}
				return
			}
			writes++
			if behavior == "reject" {
				w.WriteHeader(422)
				return
			}
			generation++
			_ = reply.Encode(map[string]any{"epoch": testSubjectB, "generation": generation})
		case "POST /v1/runtime/reload":
			reloads++
			var pin blazeSwapRequest
			data, err := os.ReadFile(active)
			if err != nil || json.NewDecoder(r.Body).Decode(&pin) != nil || pin.Epoch != testSubjectB ||
				pin.Generation != generation || pin.Config != nil ||
				bytes.Contains(data, []byte(`"raw_ip"`)) != (behavior != "packet-remove") {
				t.Error("unbound file reload or missing staged document")
				w.WriteHeader(400)
				return
			}
			if behavior == "packet-lost" {
				generation++
				w.WriteHeader(503)
				return
			}
			if behavior == "packet-reject" {
				w.WriteHeader(422)
				return
			}
			generation++
			_ = reply.Encode(map[string]any{"epoch": testSubjectB, "generation": generation})
		default:
			t.Error("unexpected management endpoint")
			w.WriteHeader(404)
		}
	}), ReadHeaderTimeout: time.Second}
	defer server.Close()
	go server.Serve(listener)
	set := func(value string) {
		mu.Lock()
		defer mu.Unlock()
		behavior = value
	}
	engine := &blazeProfileFixtureEngine{management: blazeManagement{socket: path, secret: secret}}
	driver := &blazeCoreDriver{engine: engine, stateDir: stateDir}
	assertBlazeResult(t, driver, managedBlazeTestMessage(t, 1), "running", "")
	if err = os.MkdirAll(configDir, 0700); err != nil {
		t.Fatal(err)
	}
	initial, err := blazeManagedDocumentConfig(blazeContainerSocketDir, secret)
	if err != nil {
		t.Fatal(err)
	}
	if err = writeBlazePrivate(active, initial); err != nil {
		t.Fatal(err)
	}
	cert, key, _ := blazeTestCertificate(t)
	host := blazeTestHostname
	profile := blazeProfileMessage(t, 1, &host, map[string]int{"vless": 18443}, cert, key).Payload.AsMap()
	profile["document"] = map[string]any{"version": float64(1)}
	profile["operation_id"] = testSubjectA
	apply := func(operation string) map[string]any {
		msg, buildErr := newControlMessage(testSubjectA, blazeProfileKind, blazeCoreID, 1, profile)
		if buildErr != nil {
			t.Fatal(buildErr)
		}
		msg.Operation = operation
		return driver.ApplyProfile(context.Background(), msg)
	}
	set("supported")
	if result := apply("check"); result["error_code"] != "profile_restart_required" {
		t.Fatal("offered swap to an older panel")
	}
	profile["allow_swap"] = true
	set("without-proxy-users")
	inbounds := map[string]any{}
	for i, kind := range []string{"socks", "mixed", "http"} {
		inbounds[kind] = map[string]any{
			"listen": []string{"127.0.0.1:31001", "127.0.0.1:31002", "127.0.0.1:31003"}[i],
			"protocol": map[string]any{"type": kind, "users": []any{
				map[string]any{"username": "alice", "password": "first"},
				map[string]any{"username": "bob", "password": "second"},
			}},
		}
	}
	doc := profile["document"].(map[string]any)
	doc["inbounds"] = inbounds
	if result := apply("check"); result["error_code"] != "invalid_profile" {
		t.Fatalf("list accepted without declared requirement: %v", result)
	}
	profile["required_capabilities"] = map[string]any{"proxy_users": 1}
	for _, op := range []string{"check", "reload"} {
		if result := apply(op); result["error_code"] != "profile_preflight" {
			t.Fatalf("missing runtime evidence on %s: %v", op, result)
		}
	}
	set("supported")
	if result := apply("check"); result["mode"] != "swap" {
		t.Fatalf("advertised capability refused: %v", result)
	}
	delete(doc, "inbounds")
	delete(profile, "required_capabilities")
	for _, test := range []struct{ behavior, field, want string }{
		{"legacy", "error_code", "profile_restart_required"}, {"partial", "error_code", "profile_restart_required"},
		{"restart", "error_code", "profile_restart_required"},
		{"stale", "error_code", "stale_profile"},
		{"unavailable", "error_code", "profile_unavailable"},
		{"supported", "mode", "swap"},
	} {
		set(test.behavior)
		if result := apply("check"); result[test.field] != test.want {
			t.Fatalf("preflight %s: %v", test.behavior, result)
		}
	}
	delete(profile, "allow_swap")
	profile["expected_mode"] = "swap"
	profile["expected_epoch"] = testSubjectB
	profile["expected_runtime"] = "1"
	set("legacy")
	if result := apply("reload"); result["error_code"] != "stale_profile" {
		t.Fatal("lost capability downgraded a confirmed swap", result)
	}
	if data, readErr := os.ReadFile(active); readErr != nil || !bytes.Equal(data, initial) {
		t.Fatal("preflight changed disk")
	}
	set("supported")
	doc["inbounds"] = inbounds
	profile["required_capabilities"] = map[string]any{"proxy_users": 1}
	for range 2 {
		if result := apply("reload"); result["status"] != "applied" || result["native_generation"] != "2" {
			t.Fatal("swap or replay failed", result)
		}
	}
	accepted, err := os.ReadFile(active)
	if err != nil || bytes.Equal(accepted, initial) {
		t.Fatal("confirmed replacement not persisted")
	}
	delete(profile, "required_capabilities")
	profile["revision"] = float64(2)
	profile["expected_runtime"] = "2"
	profile["host"], profile["ports"] = nil, map[string]any{}
	delete(profile, "certificate")
	delete(profile, "private_key")
	target := map[string]any{"cert": cert, "key": key, "protocol": map[string]any{"type": "trojan", "password": "fixture"}}
	tlsListener := map[string]any{"listen": "127.0.0.1:18443", "transport": "tcp", "routing": "allow-all-direct",
		"protocol": map[string]any{"type": "tls", "tls_targets": map[string]any{host: target}}}
	profile["document"] = map[string]any{"version": float64(1), "inbounds": map[string]any{"tls": tlsListener}}
	if result := apply("reload"); result["status"] != "applied" {
		t.Fatal("document TLS installation", result)
	}
	accepted, err = os.ReadFile(active)
	if err != nil || bytes.Contains(accepted, []byte("PRIVATE KEY")) {
		t.Fatal("profile must reference a live private file")
	}
	cert2, key2, _ := blazeTestCertificate(t)
	target["cert"], target["key"] = cert2, key2
	profile["revision"], profile["expected_runtime"], profile["allow_swap"] = float64(3), "3", true
	result := apply("check")
	if result["mode"] != "patch" || result["disruptive"] != false {
		t.Fatal("no live TLS plan", result)
	}
	paths, _ := filepath.Glob(filepath.Join(configDir, "wl-tls-*.pem"))
	if len(paths) != 1 {
		t.Fatal("preview leaked material")
	}
	readPair := func() []byte {
		pair, readErr := readBlazePrivateFile(paths[0], 192000)
		if readErr != nil {
			t.Fatal(readErr)
		}
		return pair
	}
	if !bytes.Contains(readPair(), []byte(key)) {
		t.Fatal("preview changed the serving identity")
	}
	profile["expected_mode"] = "patch"
	tlsListener["listen"] = "127.0.0.1:18444"
	if result := apply("reload"); result["error_code"] != "stale_profile" {
		t.Fatal("structural change admitted as live patch", result)
	}
	tlsListener["listen"] = "127.0.0.1:18443"
	target["key"] = key
	if result := apply("reload"); result["status"] == "applied" || !bytes.Contains(readPair(), []byte(key)) {
		t.Fatal("bad pair published", result)
	}
	target["key"] = key2
	for range 2 {
		if result := apply("reload"); result["status"] != "applied" || result["native_generation"] != "3" || !bytes.Contains(readPair(), []byte(key2)) {
			t.Fatal("rotation or replay failed", result)
		}
	}
	profile["revision"], profile["expected_mode"] = float64(4), "swap"
	profile["certificate"], profile["private_key"], profile["host"] = cert, key, host
	profile["document"] = map[string]any{"version": float64(1)}
	profile["ports"] = map[string]any{"vless": float64(18444)}
	set("reject")
	if result := apply("reload"); result["error_code"] != "profile_rejected" {
		t.Fatal("rejected swap acknowledged", result)
	}
	if data, readErr := os.ReadFile(active); readErr != nil || !bytes.Equal(data, accepted) {
		t.Fatal("rejection changed the active file")
	}
	testPacketRouterSwap(t, profile, active, set, apply)
	mu.Lock()
	defer mu.Unlock()
	if writes != 3 || reloads != 4 || engine.starts != 1 {
		t.Fatal("unexpected mutation, reload, or restart", writes, reloads, engine.starts)
	}
}

func testPacketRouterSwap(t *testing.T, profile map[string]any, active string, set func(string), apply func(string) map[string]any) {
	t.Helper()
	previous, err := os.ReadFile(active)
	if err != nil {
		t.Fatal(err)
	}
	delete(profile, "certificate")
	delete(profile, "private_key")
	profile["ports"], profile["host"] = map[string]any{}, nil
	profile["revision"], profile["allow_swap"] = float64(5), true
	protocol := map[string]any{"type": "wireguard", "traffic": "raw_ip", "peers": []any{}}
	wg := map[string]any{"protocol": protocol, "listen": "0.0.0.0:31822", "routing": "block-all"}
	profile["document"] = map[string]any{"version": float64(1), "inbounds": map[string]any{"site": wg}}
	set("packet-reject")
	if plan := apply("check"); plan["mode"] != "swap" || plan["disruptive"] != true {
		t.Fatal("packet router needs a disruptive checked swap", plan)
	}
	assertFile := func(want []byte) {
		t.Helper()
		if got, err := os.ReadFile(active); err != nil || !bytes.Equal(got, want) {
			t.Fatal("unexpected active file after preview or rejection")
		}
	}
	assertFile(previous)
	delete(profile, "allow_swap")
	if result := apply("reload"); result["error_code"] != "profile_rejected" {
		t.Fatal("packet router rejection", result)
	}
	assertFile(previous)
	profile["revision"] = float64(6)
	set("packet-add")
	for range 2 {
		if result := apply("reload"); result["status"] != "applied" || result["native_generation"] != "4" {
			t.Fatal("packet router reload or replay", result)
		}
	}
	profile["revision"], profile["expected_runtime"] = float64(7), "4"
	protocol["traffic"] = "tcp_udp"
	set("packet-remove")
	if result := apply("reload"); result["status"] != "applied" || result["native_generation"] != "5" {
		t.Fatal("removal must reload the running packet router", result)
	}
	profile["revision"], profile["expected_runtime"] = float64(8), "5"
	protocol["traffic"] = "raw_ip"
	set("packet-lost")
	for range 2 {
		if result := apply("reload"); result["error_code"] != "profile_uncertain" {
			t.Fatal("lost reload acknowledgement must not apply or retry", result)
		}
	}
}
