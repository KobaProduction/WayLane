package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"slices"
	"strings"
	"testing"

	"google.golang.org/protobuf/types/known/structpb"
)

const syncSubjectA = "12345678-1000-4010-8010-000000000001"
const syncSubjectB = "12345678-1000-4010-8010-000000000002"

func syncFixture(leased string) json.RawMessage {
	return json.RawMessage(`{"inbounds":[{"tag":"leased","protocol":"vless","port":18443,"settings":{"clients":[` + leased + `]}},` +
		`{"tag":"other","protocol":"vmess","port":18888,"settings":{"clients":[{"email":"untouched"}]}}],` +
		`"outbounds":[{"tag":"direct","protocol":"freedom"}],"routing":{"rules":[]}}`)
}

func syncClient(uuid string) string { return `{"email":"` + uuid + `","id":"` + uuid + `"}` }

func TestManagedXraySyncPlanDoesNotFlushOrReplaceHandlers(t *testing.T) {
	manual := `{"email":"manually-managed"}`
	before := syncFixture(syncClient(syncSubjectA) + "," + manual)
	after := syncFixture(syncClient(syncSubjectB) + "," + manual)
	deltas, err := xraySyncManagedDeltas(before, after, []string{"leased"})
	if err != nil {
		t.Fatal(err)
	}
	staged := 0
	steps, err := stageXraySyncDeltas("fixture", func(kind string, item json.RawMessage) (string, error) {
		staged++
		if kind != "inbounds" || strings.Contains(string(item), manual) {
			t.Fatal("an unrelated account would enter a mutating command")
		}
		return "/synthetic/inbound.json", nil
	}, deltas)
	if err != nil || len(steps) != 2 || staged != 2 {
		t.Fatalf("expected exactly two account operations: %v", err)
	}
	if !slices.Equal(steps[0].forward, []string{"rmu", "-s", "fixture", "-tag=leased", syncSubjectA}) ||
		!slices.Equal(steps[1].forward, []string{"adu", "-s", "fixture", "/synthetic/inbound.json"}) ||
		steps[0].inverse[0] != "adu" || steps[1].inverse[0] != "rmu" {
		t.Fatal("unexpected action or missing compensation")
	}
}

func TestManagedXraySyncRejectsProfileOrOwnershipDrift(t *testing.T) {
	before := string(syncFixture(syncClient(syncSubjectA)))
	for _, test := range []struct {
		name, from, to string
	}{
		{"listener", `"port":18443`, `"port":19443`},
		{"tag", `"tag":"leased"`, `"tag":"another"`},
		{"tls", `"port":18443`, `"port":18443,"streamSettings":{"security":"tls"}`},
		{"outbound", `"protocol":"freedom"`, `"protocol":"blackhole"`},
		{"routing", `"rules":[]`, `"rules":[{}]`},
		{"unmanaged client", `"email":"untouched"`, `"email":"changed"`},
		{"unleased account", syncClient(syncSubjectA), `{"email":"manually-managed"}`},
	} {
		t.Run(test.name, func(t *testing.T) {
			after := strings.Replace(before, test.from, test.to, 1)
			if _, err := xraySyncManagedDeltas(json.RawMessage(before), json.RawMessage(after), []string{"leased"}); !errors.Is(err, errLiveRequiresRestart) {
				t.Fatalf("non-account change was not rejected: %v", err)
			}
		})
	}
	unsupported := json.RawMessage(strings.Replace(before, `"protocol":"vless"`, `"protocol":"socks"`, 1))
	if _, err := xraySyncManagedDeltas(unsupported, unsupported, []string{"leased"}); !errors.Is(err, errLiveRequiresRestart) {
		t.Fatal("no-op must still reject unsupported inbound protocol")
	}
}

func TestManagedXraySyncMetadataAndRuntimeAcknowledgement(t *testing.T) {
	for _, tags := range [][]string{nil, {"b", "a"}, {"a", "a"}, {xrayControlTag}, {"a", ""}} {
		if validXraySyncTags(tags) {
			t.Fatal("invalid manual scope accepted")
		}
	}
	if !validXraySyncTags([]string{"leased", "other"}) {
		t.Fatal("valid ordered managed scope rejected")
	}
	if !xraySyncUserAcknowledged("adu", []byte("result: ok\nAdded 1 user(s) in total.\n")) ||
		!xraySyncUserAcknowledged("rmu", []byte("Removed 1 user(s) in total.\n")) {
		t.Fatal("affirmative per-account response rejected")
	}
	if xraySyncUserAcknowledged("adu", []byte("RPC refused\nAdded 0 user(s) in total.\n")) ||
		xraySyncUserAcknowledged("rmu", []byte("Removed 2 user(s) in total.\n")) ||
		xraySyncUserAcknowledged("rmu", []byte("Added 1 user(s) in total.\n")) {
		t.Fatal("zero-exit or wrong count mistaken for application")
	}
}

func TestManagedXraySyncDoesNotReplayAmbiguousOrSupersededChanges(t *testing.T) {
	desired := xrayDesired{Generation: 8, AppliedGeneration: 7}
	applied := xrayLocalState{Generation: 8, Status: "running", SyncFingerprint: "expected"}
	interrupted := xrayLocalState{Generation: 8, Status: "error", SyncFingerprint: "expected", Error: xraySyncUnconfirmed}
	for _, test := range []struct {
		state  xrayLocalState
		digest string
		want   coreApplyResult
	}{
		{applied, "expected", coreApplyResult{Status: "running"}},
		{applied, "different", xraySyncError(xraySyncStale)},
		{interrupted, "expected", xraySyncError(xraySyncUnconfirmed)},
		{xrayLocalState{Generation: 9, Status: "running"}, "expected", xraySyncError(xraySyncStale)},
		{xrayLocalState{Generation: 8, Status: "running"}, "expected", xraySyncError(xraySyncStale)},
	} {
		if got, done := xraySyncReplay(test.state, desired, test.digest); !done || got != test.want {
			t.Fatalf("incorrect replay: %+v, %v", got, done)
		}
	}
	if _, done := xraySyncReplay(xrayLocalState{Generation: 7}, desired, "expected"); done {
		t.Fatal("genuinely new fenced generation was mistaken for replay")
	}
}

func TestManagedXraySyncEchoesOperationEvenWhenExplicitlyRejected(t *testing.T) {
	const uuid = "11111111-1111-4111-8111-111111111111"
	payload, err := structpb.NewStruct(map[string]any{"configured": true, "generation": 8, "action": "reconfigure"})
	if err != nil {
		t.Fatal(err)
	}
	state := t.TempDir()
	mock := &mockBinaryStream{inbox: []*controlEnvelope{
		{ProtocolVersion: 1, NodeUUID: uuid, MessageID: "ack", Kind: "hello_ack"},
		{ProtocolVersion: 1, NodeUUID: uuid, MessageID: "request", Kind: "desired", CoreID: "xray/default",
			Generation: 8, Operation: xraySubscriptionSync, Payload: payload},
	}}
	if err = runControlStreamDrivers(context.Background(), mock, identity{UUID: uuid}, state,
		map[string]coreDriver{"xray/default": &xrayCoreDriver{stateDir: state}}); !errors.Is(err, io.EOF) {
		t.Fatalf("malformed action closed the fixture before typed result: %v", err)
	}
	for _, result := range mock.sent {
		if result.Kind == "result" && result.CoreID == "xray/default" && result.Generation == 8 &&
			result.Operation == xraySubscriptionSync && result.Status == "error" && result.ErrorCode == xraySyncInvalid {
			return
		}
	}
	t.Fatal("missing operation-bound rejection")
}
