package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"google.golang.org/protobuf/types/known/structpb"
)

func testBlazeOfficialImage() string {
	return "ghcr.io/kobaproduction/blazecore@sha256:" + strings.Repeat("d", 64)
}

func testBlazeOfficialMessage(t *testing.T, generation int) *controlEnvelope {
	t.Helper()
	msg := blazeTestMessage(t, generation, "deploy")
	var seed map[string]any
	if err := json.Unmarshal([]byte(blazeManagedDocumentConfigJSON), &seed); err != nil {
		t.Fatal(err)
	}
	msg.Payload.Fields["version"] = structpb.NewStringValue("0.33")
	msg.Payload.Fields["image"] = structpb.NewStringValue(testBlazeOfficialImage())
	var err error
	msg.Payload.Fields["config"], err = structpb.NewValue(seed)
	if err != nil {
		t.Fatal(err)
	}
	return msg
}

func TestBlazeOfficialStrictDesired(t *testing.T) {
	msg := testBlazeOfficialMessage(t, 3)
	if _, err := decodeBlazeDesired(msg.Payload); err != nil {
		t.Fatal(err)
	}
	for _, version := range []string{"", "v0.33", "0.033", "0.33.0", "0.33+gdeafbead1234", "0.33\n"} {
		msg.Payload.Fields["version"] = structpb.NewStringValue(version)
		if _, err := decodeBlazeDesired(msg.Payload); err == nil {
			t.Fatalf("non-canonical version accepted: %q", version)
		}
	}
	msg = testBlazeOfficialMessage(t, 3)
	msg.Payload.Fields["config"].GetStructValue().Fields["management"] = structpb.NewNullValue()
	if _, err := decodeBlazeDesired(msg.Payload); err == nil {
		t.Fatal("secret-bearing or altered bootstrap accepted")
	}
	msg = testBlazeOfficialMessage(t, 3)
	msg.Payload.Fields["image"] = structpb.NewStringValue("ghcr.io/kobaproduction/blazecore:v0.33")
	if _, err := decodeBlazeDesired(msg.Payload); err == nil {
		t.Fatal("mutable registry tag accepted")
	}
	legacy := blazeTestMessage(t, 3, "deploy")
	legacy.Payload.Fields["version"] = structpb.NewStringValue("0.33")
	if _, err := decodeBlazeDesired(legacy.Payload); err == nil {
		t.Fatal("official metadata accepted on legacy image")
	}
}

func testBlazeOfficialRuntime(t *testing.T) (*blazeChildRuntime, *testBlazeDocker) {
	t.Helper()
	if !blazeDriverSupported() {
		t.Skip("Linux amd64 managed Core")
	}
	docker := &testBlazeDocker{version: "BlazeCore 0.33", runningVersion: "BlazeCore 0.33"}
	check := func(context.Context, string) error { return nil }
	return &blazeChildRuntime{
		runner: docker, stateDir: privateBlazeTestState(t), probe: check, officialManagementReady: check,
	}, docker
}

func TestBlazeOfficialUsesNativeBootstrapAndReconfirmsOwnChild(t *testing.T) {
	runtime, docker := testBlazeOfficialRuntime(t)
	d := &blazeCoreDriver{engine: runtime, stateDir: runtime.stateDir}
	msg := testBlazeOfficialMessage(t, 1)
	got, err := d.ApplyDesired(context.Background(), msg)
	if err != nil || got.Status != "running" || got.BlazeOfficial == nil ||
		got.BlazeOfficial.Image != testBlazeOfficialImage() || got.BlazeOfficial.Version != "0.33" {
		t.Fatalf("missing actual readiness/version receipt: %#v %v", got, err)
	}
	config, err := os.ReadFile(filepath.Join(runtime.stateDir, "blazecore", "g-1", "config", "config.json"))
	var document map[string]any
	if err != nil || json.Unmarshal(config, &document) != nil || document["version"] != float64(1) ||
		document["management"] == nil || document["inbounds"] == nil {
		t.Fatal("running profile is not the native managed document")
	}
	docker.runningVersion = "BlazeCore 0.34"
	assertBlazeResult(t, d, msg, "error", "blazecore_unhealthy")
	if !docker.exists || !docker.running {
		t.Fatal("failed replay probe interrupted the existing child")
	}
}

func TestBlazeOfficialCannotDisruptAnExistingChild(t *testing.T) {
	runtime, docker := testBlazeOfficialRuntime(t)
	runtime.managementReady = func(context.Context, string) error { return nil }
	docker.version = "BlazeCore 0.3.7"
	d := &blazeCoreDriver{engine: runtime, stateDir: runtime.stateDir}
	assertBlazeResult(t, d, blazeTestMessage(t, 1, "deploy"), "running", "")
	before, err := readBlazeState(runtime.stateDir)
	if err != nil {
		t.Fatal(err)
	}
	commandCount := len(docker.commands)
	assertBlazeResult(t, d, testBlazeOfficialMessage(t, 2), "error", "blazecore_stop_required")
	after, err := readBlazeState(runtime.stateDir)
	if err != nil || before != after || len(docker.commands) != commandCount || !docker.running {
		t.Fatal("rejected deploy changed active core, generation, or runtime")
	}
}

func TestBlazeOfficialFailuresNeverReportRunning(t *testing.T) {
	for _, failure := range []string{"pull", "version", "native_check", "running_version"} {
		t.Run(failure, func(t *testing.T) {
			runtime, docker := testBlazeOfficialRuntime(t)
			switch failure {
			case "pull":
				docker.pullErr = errors.New("synthetic missing image")
			case "version":
				docker.version = "BlazeCore 0.34"
			case "native_check":
				docker.preflightErr = errors.New("synthetic invalid native configuration")
			case "running_version":
				docker.runningVersion = "BlazeCore 0.34"
			}
			d := &blazeCoreDriver{engine: runtime, stateDir: runtime.stateDir}
			assertBlazeResult(t, d, testBlazeOfficialMessage(t, 1), "error", "blazecore_apply_failed")
			state, err := readBlazeState(runtime.stateDir)
			if err != nil || state.Status != "stopped" || state.AppliedGeneration != 0 || state.Version != "" || docker.exists {
				t.Fatalf("failure marked applied or candidate left running: %+v %v", state, err)
			}
			if failure == "running_version" {
				return
			}
			for _, cmd := range docker.commands {
				if cmd[0] == "run" && cmd[1] == "-d" {
					t.Fatal("failed preflight started a Core")
				}
			}
		})
	}
}

func TestBlazeOfficialRequiresSameSessionCapabilityAndReturnsRuntimeIdentity(t *testing.T) {
	for _, negotiated := range []bool{false, true} {
		runtime, docker := testBlazeOfficialRuntime(t)
		msg := testBlazeOfficialMessage(t, 1)
		ack := &controlEnvelope{ProtocolVersion: 1, NodeUUID: msg.NodeUUID, MessageID: "test-hello", Kind: "hello_ack"}
		if negotiated {
			ack.Payload, _ = structpb.NewStruct(map[string]any{"server_capabilities": []any{blazeOfficialImageCapability}})
		}
		stream := &mockBinaryStream{inbox: []*controlEnvelope{ack, msg}}
		driver := &blazeCoreDriver{engine: runtime, stateDir: runtime.stateDir}
		err := runControlStreamDrivers(context.Background(), stream, identity{UUID: msg.NodeUUID},
			runtime.stateDir, map[string]coreDriver{blazeCoreID: driver})
		if !negotiated {
			if err == nil || docker.exists || len(docker.commands) != 0 {
				t.Fatalf("unnegotiated release was applied: %v", err)
			}
			continue
		}
		if err != io.EOF || len(stream.sent) < 3 {
			t.Fatalf("negotiated release did not finish: %v", err)
		}
		reply := stream.sent[len(stream.sent)-1]
		if reply.Kind != "result" || reply.Status != "running" || reply.Generation != 1 ||
			reply.Payload.GetFields()["image"].GetStringValue() != testBlazeOfficialImage() ||
			reply.Payload.GetFields()["version"].GetStringValue() != "0.33" {
			t.Fatalf("missing observed response identity: %#v", reply)
		}
	}
}

func TestBlazeOfficialManagementReadinessProvesPrivateDocumentAPI(t *testing.T) {
	base, err := os.MkdirTemp("", "blaze-official-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(base)
	run := filepath.Join(base, "run")
	if err = os.Mkdir(run, 0700); err != nil {
		t.Fatal(err)
	}
	const secret = "0101010101010101010101010101010101010101010101010101010101010101"
	if err = writeBlazePrivate(filepath.Join(base, "admin-token"), []byte(secret)); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(run, "admin.sock")
	listener, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	if err = os.Chmod(path, 0600); err != nil {
		t.Fatal(err)
	}
	var documentReady atomic.Bool
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.Header.Get("Authorization") != "Bearer "+secret {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		encoder := json.NewEncoder(w)
		switch r.URL.Path {
		case "/v1/runtime":
			_ = encoder.Encode(map[string]any{"epoch": testSubjectB, "generation": 1, "ready": true})
		case "/v1/inbound-access":
			_ = encoder.Encode(map[string]any{"epoch": testSubjectB, "revision": 0, "subjects": []any{}})
		case "/v1/runtime/capabilities":
			_ = encoder.Encode(map[string]any{"replace": true, "preview": documentReady.Load(), "validate": true,
				"max_config_request_bytes": 4194304, "unrelated_additive_capability": true})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	})}
	go func() { _ = server.Serve(listener) }()
	defer server.Close()
	if blazeCheckOfficialManagement(context.Background(), base) == nil {
		t.Fatal("partial authenticated management API was reported as compatible")
	}
	documentReady.Store(true)
	if err = blazeCheckOfficialManagement(context.Background(), base); err != nil {
		t.Fatalf("private authenticated runtime, access and document capabilities were not accepted: %v", err)
	}
}

func TestBlazeGrantDoesNotChangeGeneration(t *testing.T) {
	runtime, _ := testBlazeOfficialRuntime(t)
	d := &blazeCoreDriver{engine: runtime, stateDir: runtime.stateDir}
	msg := testBlazeOfficialMessage(t, 1)
	if result, err := d.ApplyDesired(context.Background(), msg); err != nil || result.Status != "running" {
		t.Fatal("fixture not running")
	}
	msg.Payload.Fields["registry_token"] = structpb.NewStringValue("ephemeral-test")
	if result, err := d.ApplyDesired(context.Background(), msg); err != nil || result.Status != "running" {
		t.Fatal("fresh grant broke replay")
	}
	legacy := blazeTestMessage(t, 2, "deploy")
	legacy.Payload.Fields["registry_token"] = structpb.NewStringValue("ephemeral-test")
	if _, err := decodeBlazeDesired(legacy.Payload); err == nil {
		t.Fatal("unrelated package accepted grant")
	}
}
