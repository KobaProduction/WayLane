package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"google.golang.org/protobuf/types/known/structpb"
)

func blazeTestImage() string {
	return "ghcr.io/arthurkoba/blazecore@sha256:" + strings.Repeat("a", 64)
}

type testBlazeEngine struct {
	starts, stops, healthChecks int
	running                     bool
	startErr                    error
}

func (e *testBlazeEngine) Start(_ context.Context, _ int, _ string) error {
	e.starts++
	if e.startErr != nil {
		return e.startErr
	}
	e.running = true
	return nil
}
func (e *testBlazeEngine) Stop(context.Context) error {
	e.stops++
	e.running = false
	return nil
}
func (e *testBlazeEngine) Healthy(context.Context, int, string) error {
	e.healthChecks++
	if !e.running {
		return errors.New("not running")
	}
	return nil
}
func (e *testBlazeEngine) Stopped(context.Context) error {
	if e.running {
		return errors.New("still running")
	}
	return nil
}

func blazeTestMessage(t *testing.T, generation int, action string) *controlEnvelope {
	t.Helper()
	payload := map[string]any{"configured": true, "generation": float64(generation), "action": action}
	if action == "deploy" {
		var config any
		if err := json.Unmarshal([]byte(blazeConfigForImage(blazeTestImage())), &config); err != nil {
			t.Fatal(err)
		}
		payload["image"] = blazeTestImage()
		payload["config"] = config
	}
	p, err := structpb.NewStruct(payload)
	if err != nil {
		t.Fatal(err)
	}
	return &controlEnvelope{ProtocolVersion: 1, NodeUUID: "11111111-1111-4111-8111-111111111111",
		MessageID: "synthetic-blaze", Kind: "desired", CoreID: blazeCoreID, Generation: uint64(generation), Operation: action, Payload: p}
}

func privateBlazeTestState(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	return dir
}

func assertBlazeResult(t *testing.T, d *blazeCoreDriver, msg *controlEnvelope, status, code string) {
	t.Helper()
	result, err := d.ApplyDesired(context.Background(), msg)
	if err != nil || result.Status != status || result.ErrorCode != code {
		t.Fatalf("unexpected result %+v, %v; want %s/%s", result, err, status, code)
	}
}

func TestBlazeCoreGenerationLifecycle(t *testing.T) {
	dir := privateBlazeTestState(t)
	e := &testBlazeEngine{}
	d := &blazeCoreDriver{engine: e, stateDir: dir}
	deploy := blazeTestMessage(t, 1, "deploy")
	assertBlazeResult(t, d, deploy, "running", "")
	state, err := readBlazeState(dir)
	if err != nil || state.AppliedGeneration != 1 || state.LastGeneration != 1 {
		t.Fatalf("bad applied state: %+v %v", state, err)
	}
	// Simulate a new WSS driver object after reconnect, with the same disk.
	d = &blazeCoreDriver{engine: e, stateDir: dir}
	assertBlazeResult(t, d, deploy, "running", "")
	if e.starts != 1 {
		t.Fatal("replayed deploy started another child")
	}
	changed := blazeTestMessage(t, 1, "deploy")
	changed.Payload.Fields["image"] = structpb.NewStringValue("ghcr.io/arthurkoba/blazecore@sha256:" + strings.Repeat("b", 64))
	assertBlazeResult(t, d, changed, "error", "blazecore_generation_conflict")
	assertBlazeResult(t, d, blazeTestMessage(t, 2, "deploy"), "error", "blazecore_stop_required")
	assertBlazeResult(t, d, blazeTestMessage(t, 3, "stop"), "stopped", "")
	assertBlazeResult(t, d, blazeTestMessage(t, 3, "stop"), "stopped", "")
	if e.stops != 1 {
		t.Fatal("replayed stop mutated Docker again")
	}
	assertBlazeResult(t, d, deploy, "error", "blazecore_stale_generation")
	assertBlazeResult(t, d, blazeTestMessage(t, 4, "deploy"), "running", "")
	if e.starts != 2 {
		t.Fatal("explicit redeploy did not start new generation")
	}
	e.running = false
	assertBlazeResult(t, d, blazeTestMessage(t, 4, "deploy"), "error", "blazecore_unhealthy")
	if e.starts != 2 {
		t.Fatal("readiness failure silently restarted Core")
	}
}

func TestBlazeCoreFailedAndInterruptedDeployment(t *testing.T) {
	dir := privateBlazeTestState(t)
	e := &testBlazeEngine{startErr: errors.New("synthetic private data")}
	d := &blazeCoreDriver{engine: e, stateDir: dir}
	msg := blazeTestMessage(t, 1, "deploy")
	assertBlazeResult(t, d, msg, "error", "blazecore_apply_failed")
	assertBlazeResult(t, d, msg, "error", "blazecore_apply_failed")
	if e.starts != 1 {
		t.Fatal("failed generation retried")
	}
	s, err := readBlazeState(dir)
	if err != nil || s.AppliedGeneration != 0 {
		t.Fatalf("failure marked applied: %+v %v", s, err)
	}
	s.ResultStatus = "pending"
	s.ErrorCode = ""
	if err = saveBlazeState(dir, s); err != nil {
		t.Fatal(err)
	}
	assertBlazeResult(t, d, msg, "error", "blazecore_interrupted")
	assertBlazeResult(t, d, blazeTestMessage(t, 2, "stop"), "stopped", "")
	if e.stops != 1 {
		t.Fatal("explicit stop did not reconcile")
	}
}

func TestBlazeCoreRejectsUnboundedOrNonPilotConfiguration(t *testing.T) {
	dir := privateBlazeTestState(t)
	e := &testBlazeEngine{}
	d := &blazeCoreDriver{engine: e, stateDir: dir}
	for _, mutate := range []func(*controlEnvelope){
		func(m *controlEnvelope) {
			m.Payload.Fields["image"] = structpb.NewStringValue("ghcr.io/arthurkoba/blazecore:latest")
		},
		func(m *controlEnvelope) {
			m.Payload.Fields["image"] = structpb.NewStringValue("ghcr.io/other/blazecore@sha256:" + strings.Repeat("a", 64))
		},
		func(m *controlEnvelope) {
			m.Payload.Fields["config"].GetListValue().Values[0].GetStructValue().Fields["address"] = structpb.NewStringValue("0.0.0.0:1080")
		},
		func(m *controlEnvelope) {
			m.Payload.Fields["config"].GetListValue().Values[0].GetStructValue().Fields["protocol"].GetStructValue().Fields["udp_enabled"] = structpb.NewBoolValue(true)
		},
		func(m *controlEnvelope) {
			m.Payload.Fields["config"].GetListValue().Values[0].GetStructValue().Fields["clash_api_address"] = structpb.NewStringValue("0.0.0.0:9090")
		},
		func(m *controlEnvelope) { m.Payload.Fields["unexpected"] = structpb.NewStringValue("value") },
	} {
		m := blazeTestMessage(t, 1, "deploy")
		mutate(m)
		assertBlazeResult(t, d, m, "error", "blazecore_invalid_config")
	}
	msg := blazeTestMessage(t, 1, "deploy")
	msg.Operation = "stop"
	assertBlazeResult(t, d, msg, "error", "blazecore_invalid_envelope")
	if e.starts != 0 || e.stops != 0 {
		t.Fatal("invalid command reached runtime")
	}
	// Never traverse a symlink to another Core's state.
	if err := os.Symlink(t.TempDir(), filepath.Join(dir, "blazecore")); err != nil {
		t.Fatal(err)
	}
	assertBlazeResult(t, d, blazeTestMessage(t, 1, "deploy"), "error", "blazecore_state_unavailable")
}

func TestBlazeCoreUsesExistingWSSDispatcher(t *testing.T) {
	dir := privateBlazeTestState(t)
	e := &testBlazeEngine{}
	d := &blazeCoreDriver{engine: e, stateDir: dir}
	msg := blazeTestMessage(t, 1, "deploy")
	wire, err := msg.MarshalBinary()
	if err != nil {
		t.Fatal(err)
	}
	decoded := &controlEnvelope{}
	if err = decoded.UnmarshalBinary(wire); err != nil {
		t.Fatal(err)
	}
	stream := &mockBinaryStream{inbox: []*controlEnvelope{
		{ProtocolVersion: 1, NodeUUID: msg.NodeUUID, MessageID: "hello-ack", Kind: "hello_ack"},
		decoded,
	}}
	err = runControlStreamDrivers(context.Background(), stream, identity{UUID: msg.NodeUUID}, dir, map[string]coreDriver{blazeCoreID: d})
	if err != io.EOF {
		t.Fatalf("unexpected WSS result %v", err)
	}
	for _, v := range stream.sent {
		if v.Kind == "result" && v.CoreID == blazeCoreID && v.Generation == 1 && v.Status == "running" {
			return
		}
	}
	t.Fatal("no BlazeCore result over existing binary WSS")
}

func TestBlazeCoreNativeJSONMatchesSharedContract(t *testing.T) {
	raw, err := os.ReadFile("../../shared/contracts/blazecore-private-socks.json")
	if err != nil || !validBlazeConfig(raw) {
		t.Fatal("native configuration differs from the shared pilot contract", err)
	}
}
