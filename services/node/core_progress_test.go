package main

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestCoreProgressNegotiationAndScope(t *testing.T) {
	msg := &controlEnvelope{NodeUUID: "local", CoreID: "xray/default", Generation: 8}
	var sent []*controlEnvelope
	send := func(update *controlEnvelope) error { sent = append(sent, update); return nil }
	coreProgress(withCoreProgress(t.Context(), false, msg, send), "pulling")
	ctx, cancel := context.WithCancel(withCoreProgress(t.Context(), true, msg, send))
	coreProgress(ctx, "verifying")
	cancel()
	coreProgress(ctx, "starting")
	if len(sent) != 1 {
		t.Fatalf("sent %d progress messages", len(sent))
	}
	got := sent[0]
	if got.NodeUUID != msg.NodeUUID || got.Kind != "core_progress" || got.CoreID != msg.CoreID || got.Generation != 8 || got.Status != "verifying" || got.Payload != nil {
		t.Fatal("wrong progress event")
	}
}

type observedVersion struct{}

func (observedVersion) Run(_ context.Context, args ...string) (string, error) {
	if strings.Join(args, " ") != "exec child /usr/local/bin/xray version" {
		return "", errCoreCommand
	}
	return "Xray 26.11.9", nil
}

func TestObserveInstalledXrayIsReadOnlyAndBoundToTheChild(t *testing.T) {
	image := "ghcr.io/xtls/xray-core@sha256:" + strings.Repeat("a", 64)
	req := coreCommand{Request: json.RawMessage(`{"version":"26.11.9","image":"` + image + `"}`)}
	child := &xrayReleaseChild{Running: true, ID: "child", Reference: image}
	local := xrayLocalState{Generation: 7, Status: "running", ImagePin: image, ImageVersion: "26.11.9"}
	result := map[string]any{}
	run := func() error {
		return observeInstalledXray(t.Context(), xrayReleaseRuntime{command: observedVersion{}}, local, child, 7, req, result)
	}
	if run() != nil || result["image"] != image || result["version"] != "26.11.9" {
		t.Fatal("missing recovery receipt")
	}
	child.Reference = "obsolete"
	if run() == nil {
		t.Fatal("accepted a different child")
	}
}

func TestCorePowerKeepsOwnedContainer(t *testing.T) {
	for _, tc := range []struct {
		action            string
		running           bool
		command, progress string
	}{
		{"disable", true, "stop --timeout 5 owned", "stopping checking_state"},
		{"enable", false, "start owned", "starting checking_state"},
		{"restart", true, "restart --timeout 5 owned", "restarting checking_state"},
		{"enable", true, "", "starting checking_state"},
		{"disable", false, "", "stopping checking_state"},
	} {
		var command string
		var stages []string
		run := func(_ context.Context, _ time.Duration, args ...string) (string, error) {
			command = strings.Join(args, " ")
			return "", nil
		}
		ctx := context.WithValue(t.Context(), coreProgressKey{}, func(stage string) { stages = append(stages, stage) })
		if err := changeCorePower(ctx, run, "owned", tc.action, tc.running); err != nil || command != tc.command || strings.Join(stages, " ") != tc.progress {
			t.Fatalf("%s: %v %q %v", tc.action, err, command, stages)
		}
	}
}
