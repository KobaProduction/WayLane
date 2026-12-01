package main

import (
	"runtime"
	"testing"
)

func TestAWGDriverAvailableInBothEnvironments(t *testing.T) {
	want := runtime.GOOS == "linux" && runtime.GOARCH == "amd64"
	for _, origin := range []string{"https://dev.panel.invalid", "https://panel.invalid"} {
		t.Setenv("CONTROL_PANEL_URL", origin)
		if awgDriverSupported() != want {
			t.Fatal("AWG availability must follow platform, not environment")
		}
		payload, err := controlTelemetryPayload(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		caps, ok := payload["capabilities"].([]any)
		if !ok {
			t.Fatal("telemetry lacks capabilities array")
		}
		found := false
		for _, item := range caps {
			if item == "awg.protobuf.binary" {
				found = true
			}
		}
		if found != want {
			t.Fatal("AWG capability and supported platform differ")
		}
	}
}
