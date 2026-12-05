package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"strconv"
	"testing"
	"time"

	"google.golang.org/protobuf/types/known/structpb"
)

func managedBlazeTestMessage(t *testing.T, generation int) *controlEnvelope {
	t.Helper()
	msg := blazeTestMessage(t, generation, "deploy")
	msg.Payload.Fields["image"] = structpb.NewStringValue(blazeStableImage)
	var config any
	if err := json.Unmarshal([]byte(blazeManagedConfigJSON), &config); err != nil {
		t.Fatal(err)
	}
	value, err := structpb.NewValue(config)
	if err != nil {
		t.Fatal(err)
	}
	msg.Payload.Fields["config"] = value
	return msg
}

func blazeSyncTestMessage(t *testing.T, generation uint64, prior blazeAccessSnapshot, grants []blazeGrant) *controlEnvelope {
	t.Helper()
	wire := make([]any, 0, len(grants))
	for _, grant := range grants {
		wire = append(wire, map[string]any{
			"subscription_uuid": grant.Subject,
			"credential_uuid":   grant.Credentials[0].UUID,
			"expires_at":        strconv.FormatUint(grant.ExpiresAt, 10),
		})
	}
	msg, err := newControlMessage(testSubjectA, blazeSyncKind, blazeCoreID, generation, map[string]any{
		"epoch": prior.Epoch, "revision": strconv.FormatUint(prior.Revision, 10), "grants": wire,
	})
	if err != nil {
		t.Fatal(err)
	}
	msg.Operation = "replace"
	return msg
}

func TestBlazeSyncRejectsMalformedAndExpiredLeases(t *testing.T) {
	now := time.Now()
	grant := nativeBlazeGrant(testSubjectA, testKeyA)
	grant.ExpiresAt = uint64(now.Unix() + 90)
	prior := blazeAccessSnapshot{Epoch: testSubjectB, Revision: 7}
	valid := func() *controlEnvelope {
		return blazeSyncTestMessage(t, 1, prior, []blazeGrant{grant})
	}
	got, grants, err := decodeBlazeSync(valid(), now)
	if err != nil || got.Revision != 7 || len(grants) != 1 || grants[0].ExpiresAt != grant.ExpiresAt {
		t.Fatal("valid lease set rejected", err)
	}
	for _, mutate := range []func(*controlEnvelope){
		func(m *controlEnvelope) { m.CoreID = "xray/default" },
		func(m *controlEnvelope) { m.Operation = "upsert" },
		func(m *controlEnvelope) { m.Generation = 0 },
		func(m *controlEnvelope) { m.Payload.Fields["revision"] = structpb.NewNumberValue(7) },
		func(m *controlEnvelope) { m.Payload.Fields["revision"] = structpb.NewStringValue("07") },
		func(m *controlEnvelope) { m.Payload.Fields["epoch"] = structpb.NewStringValue("bad") },
		func(m *controlEnvelope) { m.Payload.Fields["grants"] = structpb.NewNullValue() },
		func(m *controlEnvelope) {
			m.Payload.Fields["grants"].GetListValue().Values[0].GetStructValue().Fields["expires_at"] =
				structpb.NewStringValue(strconv.FormatInt(now.Unix(), 10))
		},
		func(m *controlEnvelope) {
			m.Payload.Fields["grants"].GetListValue().Values[0].GetStructValue().Fields["expires_at"] =
				structpb.NewStringValue(strconv.FormatInt(now.Unix()+121, 10))
		},
		func(m *controlEnvelope) {
			m.Payload.Fields["grants"].GetListValue().Values[0].GetStructValue().Fields["credential_uuid"] =
				structpb.NewStringValue(testSubjectA)
		},
		func(m *controlEnvelope) {
			list := m.Payload.Fields["grants"].GetListValue()
			list.Values = append(list.Values, list.Values[0])
		},
	} {
		msg := valid()
		mutate(msg)
		if _, _, err := decodeBlazeSync(msg, now); err == nil {
			t.Fatal("invalid lease set accepted")
		}
	}
	_, empty, err := decodeBlazeSync(blazeSyncTestMessage(t, 1, prior, nil), now)
	if err != nil || empty == nil || len(empty) != 0 {
		t.Fatal("explicit empty replacement must revoke all", err)
	}
}

// The Docker lifecycle is isolated in the fixture; the management endpoint
// is the actual Stable process. No production Core is contacted.
type nativeBlazeAccessEngine struct {
	testBlazeEngine
	management      blazeManagement
	managementCalls int
}

func (e *nativeBlazeAccessEngine) Management(_ context.Context, generation int, image string) (blazeManagement, error) {
	e.managementCalls++
	if !e.running || generation != 1 || image != blazeStableImage {
		return blazeManagement{}, errors.New("fixture is not the selected managed Core")
	}
	return e.management, nil
}

func exerciseNativeBlazeWSS(t *testing.T, ctx context.Context, d *blazeCoreDriver, sync *controlEnvelope) []blazeAccessSnapshot {
	t.Helper()
	desired := managedBlazeTestMessage(t, 1)
	ack, err := newControlMessage(testSubjectA, "hello_ack", "", 0, map[string]any{
		"server_capabilities": []any{blazeAccessCapability},
	})
	if err != nil {
		t.Fatal(err)
	}
	frames := []*controlEnvelope{ack, desired, sync}
	var inbox []*controlEnvelope
	for _, frame := range frames {
		raw, err := frame.MarshalBinary()
		if err != nil {
			t.Fatal(err)
		}
		decoded := &controlEnvelope{}
		if err = decoded.UnmarshalBinary(raw); err != nil {
			t.Fatal(err)
		}
		inbox = append(inbox, decoded)
	}
	stream := &mockBinaryStream{inbox: inbox}
	if err := runControlStreamDrivers(ctx, stream, identity{UUID: testSubjectA}, d.stateDir, map[string]coreDriver{blazeCoreID: d}); err != io.EOF {
		t.Fatalf("unexpected BlazeCore WSS termination: %v", err)
	}
	var reports []blazeAccessSnapshot
	for _, msg := range stream.sent {
		if msg.Kind != blazeAccessKind {
			continue
		}
		if msg.Generation != 1 || msg.CoreID != blazeCoreID {
			t.Fatal("wrong reported Core generation")
		}
		payload := msg.Payload.AsMap()
		if _, exists := payload["grants"]; exists {
			t.Fatal("credentials in report")
		}
		revision, err := blazeParseUint(payload["revision"].(string))
		if err != nil {
			t.Fatal(err)
		}
		reports = append(reports, blazeAccessSnapshot{Epoch: payload["epoch"].(string), Revision: revision})
	}
	if len(reports) != 2 {
		t.Fatalf("expected before/after access snapshots, got %d", len(reports))
	}
	return reports
}

func TestBlazeAccessDoesNotReportToLegacyPanel(t *testing.T) {
	engine := &nativeBlazeAccessEngine{}
	driver := &blazeCoreDriver{engine: engine, stateDir: privateBlazeTestState(t)}
	desired := managedBlazeTestMessage(t, 1)
	stream := &mockBinaryStream{inbox: []*controlEnvelope{
		{ProtocolVersion: 1, NodeUUID: testSubjectA, MessageID: "old-panel", Kind: "hello_ack"},
		desired,
	}}
	if err := runControlStreamDrivers(context.Background(), stream, identity{UUID: testSubjectA}, driver.stateDir, map[string]coreDriver{blazeCoreID: driver}); err != io.EOF {
		t.Fatal(err)
	}
	if engine.starts != 1 || engine.managementCalls != 0 {
		t.Fatal("unnegotiated access attempted")
	}
	for _, msg := range stream.sent {
		if msg.Kind == blazeAccessKind {
			t.Fatal("legacy Panel received unsupported access report")
		}
	}
}
