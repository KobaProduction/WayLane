package main

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestBlazeTunPolicyOptIn(t *testing.T) {
	dir := t.TempDir()
	if args, err := blazeTunDeviceArgs(dir); err != nil || len(args) != 0 {
		t.Fatal("absent policy must not expose host TUN", args, err)
	}
	path := filepath.Join(dir, blazeTunPolicyFile)
	good := `{"schema":"waylane.blazecore.tun-device.v1","device_name":"wl-dev-blaze"}`
	if err := os.WriteFile(path, []byte(good), 0600); err != nil {
		t.Fatal(err)
	}
	args, err := blazeTunDeviceArgs(dir)
	if err != nil || !reflect.DeepEqual(args, []string{"--device", "/dev/net/tun:/dev/net/tun:rw"}) {
		t.Fatal("approved private TUN mapping unavailable", args, err)
	}
	for _, value := range []string{
		`{"schema":"wrong","device_name":"wl-dev-blaze"}`,
		`{"schema":"waylane.blazecore.tun-device.v1","device_name":"eth0"}`,
		`{"schema":"waylane.blazecore.tun-device.v1","device_name":"wl-dev-blaze","extra":true}`,
		good + good,
	} {
		if err = os.WriteFile(path, []byte(value), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err = blazeTunDeviceArgs(dir); err == nil {
			t.Fatal("unsafe TUN policy accepted")
		}
	}
	if err = os.Chmod(path, 0644); err != nil {
		t.Fatal(err)
	}
	if _, err = blazeTunDeviceArgs(dir); err == nil {
		t.Fatal("world-readable policy accepted")
	}
}

func TestBlazeTunPolicyAppliesOnlyToOwnedChildLaunch(t *testing.T) {
	dir := privateBlazeTestState(t)
	path := filepath.Join(dir, blazeTunPolicyFile)
	policy := `{"schema":"waylane.blazecore.tun-device.v1","device_name":"wl-dev-blaze"}`
	if err := os.WriteFile(path, []byte(policy), 0600); err != nil {
		t.Fatal(err)
	}
	docker := &testBlazeDocker{version: "BlazeCore 0.3.7+g7eee57e668fb"}
	runtime := &blazeChildRuntime{
		runner: docker, stateDir: dir,
		probe:           func(context.Context, string) error { return nil },
		managementReady: func(context.Context, string) error { return nil },
	}
	if err := runtime.Start(context.Background(), 1, blazeTestImage()); err != nil {
		t.Fatal(err)
	}
	launches := 0
	for _, args := range docker.commands {
		joined := strings.Join(args, " ")
		if len(args) >= 2 && args[0] == "run" && args[1] == "-d" {
			launches++
			if !strings.Contains(joined, "--device /dev/net/tun:/dev/net/tun:rw") ||
				!strings.Contains(joined, "--cap-drop ALL") || strings.Contains(joined, "--cap-add") ||
				strings.Contains(joined, "--privileged") {
				t.Fatal("runtime did not preserve the narrow device-only contract")
			}
		} else if strings.Contains(joined, "--device") {
			t.Fatal("TUN device leaked into image preflight")
		}
	}
	if launches != 1 {
		t.Fatalf("unexpected launch count %d", launches)
	}
}
