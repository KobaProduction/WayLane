package main

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"google.golang.org/protobuf/types/known/structpb"
)

type syntheticCoreDriver struct {
	called int
	coreID string
}

func (s *syntheticCoreDriver) ApplyDesired(_ context.Context, msg *controlEnvelope) (coreApplyResult, error) {
	s.called++
	s.coreID = msg.CoreID
	return coreApplyResult{Status: "running"}, nil
}

func TestControlDispatchesRegisteredCoreUsingSameBinaryEnvelope(t *testing.T) {
	const uuid = "11111111-1111-4111-8111-111111111111"
	payload, err := structpb.NewStruct(map[string]any{"configured": true, "generation": float64(8)})
	if err != nil {
		t.Fatal(err)
	}
	mock := &mockBinaryStream{inbox: []*controlEnvelope{
		{ProtocolVersion: 1, NodeUUID: uuid, MessageID: "ack-1", Kind: "hello_ack"},
		{ProtocolVersion: 1, NodeUUID: uuid, MessageID: "desired-1", Kind: "desired",
			CoreID: blazeCoreID, Generation: 8, Payload: payload},
	}}
	driver := &syntheticCoreDriver{}
	err = runControlStreamDrivers(context.Background(), mock, identity{UUID: uuid}, t.TempDir(),
		map[string]coreDriver{blazeCoreID: driver})
	if err != io.EOF {
		t.Fatalf("expected mock stream EOF, got %v", err)
	}
	if driver.called != 1 || driver.coreID != blazeCoreID {
		t.Fatalf("wrong per-core dispatch: %+v", driver)
	}
	if len(mock.sent) < 3 || mock.sent[2].Kind != "result" || mock.sent[2].CoreID != blazeCoreID ||
		mock.sent[2].Generation != 8 || mock.sent[2].Status != "running" {
		t.Fatalf("binary result was not routed to the incoming core: %+v", mock.sent)
	}
}

func TestControlRejectsRetiredStandaloneVPNCoresWithoutTouchingState(t *testing.T) {
	const uuid = "11111111-1111-4111-8111-111111111111"
	for _, retired := range []string{"awg/default", "wireguard/default", "amneziawg/default", "amneziavpn/default"} {
		t.Run(retired, func(t *testing.T) {
			state := t.TempDir()
			legacy := filepath.Join(state, "awg")
			if err := os.Mkdir(legacy, 0700); err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(legacy, "state.json")
			if err := os.WriteFile(path, []byte("retired-state-must-remain"), 0600); err != nil {
				t.Fatal(err)
			}
			mock := &mockBinaryStream{inbox: []*controlEnvelope{
				{ProtocolVersion: 1, NodeUUID: uuid, MessageID: "desired-1", Kind: "desired", CoreID: retired, Generation: 1},
			}}
			err := runControlStream(context.Background(), mock, identity{UUID: uuid}, state, "/run/user/1000/docker.sock")
			if err == nil || !strings.Contains(err.Error(), "unknown core") {
				t.Fatalf("retired standalone core must fail closed: %v", err)
			}
			if len(mock.sent) != 1 || mock.sent[0].Kind != "hello" {
				t.Fatal("retired core should never be acknowledged as applied")
			}
			if data, err := os.ReadFile(path); err != nil || string(data) != "retired-state-must-remain" {
				t.Fatal("retired private state was changed:", err)
			}
		})
	}
}
