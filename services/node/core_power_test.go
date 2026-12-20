package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestFailedEnableConfirmsRollbackOrLeavesObservationPending(t *testing.T) {
	for _, state := range []string{"running", "exited", "unknown"} {
		calls := []string{}
		run := func(ctx context.Context, _ time.Duration, args ...string) (string, error) {
			if ctx.Err() != nil {
				t.Fatal("lost WSS canceled cleanup")
			}
			calls = append(calls, strings.Join(args, " "))
			if state == "unknown" && args[0] == "inspect" {
				return "", errCoreCommand
			}
			return state, nil
		}
		ctx, cancel := context.WithCancel(t.Context())
		cancel()
		if err := failedEnable(ctx, run, "owned", "observe_enable", errCoreCommand); !errors.Is(err, errPowerUnconfirmed) || len(calls) != 0 {
			t.Fatal("observation attempted mutation")
		}
		err := failedEnable(ctx, run, "owned", "enable", errCoreCommand)
		if strings.Join(calls, ",") != "stop --timeout 5 owned,inspect --format {{.State.Status}} owned" {
			t.Fatal("missing container-specific rollback")
		}
		if err == nil || errors.Is(err, errPowerUnconfirmed) != (state != "exited") {
			t.Fatalf("wrong result for state %s", state)
		}
	}
}

func TestObservePowerIsReadOnlyAndMatchesLastAttempt(t *testing.T) {
	for _, id := range []string{"xray/default", blazeCoreID} {
		t.Run(id, func(t *testing.T) {
			dir := t.TempDir()
			if err := os.Chmod(dir, 0700); err != nil {
				t.Fatal(err)
			}
			calls := 0
			run := func(_ context.Context, _ time.Duration, _ ...string) (string, error) {
				calls++
				return "", nil
			}
			execute := func(operation, child, uid string, generation uint64, running bool) error {
				msg := &controlEnvelope{CoreID: id, Operation: operation, Generation: generation}
				return applyPower(t.Context(), run, dir, child, running, msg, uid)
			}
			if execute("disable", "owned", syncSubjectA, 4, true) != nil ||
				execute("observe_disable", "owned", syncSubjectA, 4, false) != nil ||
				execute("observe_disable", "owned", syncSubjectA, 4, true) == nil ||
				execute("observe_disable", "owned", syncSubjectB, 4, false) == nil ||
				execute("observe_disable", "owned", syncSubjectA, 5, false) == nil ||
				execute("observe_disable", "other", syncSubjectA, 4, false) == nil ||
				execute("restart", "owned", syncSubjectB, 4, false) == nil || calls != 1 {
				t.Fatal("lost disable receipt was replayed or mismatched")
			}
			if execute("enable", "owned", syncSubjectB, 4, false) != nil ||
				execute("observe_enable", "owned", syncSubjectB, 4, true) != nil ||
				execute("observe_enable", "owned", syncSubjectB, 4, false) == nil ||
				execute("observe_disable", "owned", syncSubjectA, 4, false) == nil || calls != 2 {
				t.Fatal("lost enable receipt was replayed or superseded")
			}
		})
	}
}

func TestDisableWaitsForProofAfterDockerTimeout(t *testing.T) {
	for _, id := range []string{"xray/default", blazeCoreID} {
		dir := t.TempDir()
		if err := os.Chmod(dir, 0700); err != nil {
			t.Fatal(err)
		}
		calls := 0
		stop := func(_ context.Context, _ time.Duration, _ ...string) (string, error) {
			calls++
			return "", context.DeadlineExceeded
		}
		msg := &controlEnvelope{CoreID: id, Operation: "disable", Generation: 7}
		attempt := func(running bool) string {
			err := applyPower(t.Context(), stop, dir, "owned", running, msg, syncSubjectA)
			return powerResultStatus(msg.Operation, err)
		}
		if attempt(true) != "unconfirmed" {
			t.Fatal("Docker timeout cannot prove stop failed")
		}
		msg.Operation = "observe_disable"
		if powerResultStatus(msg.Operation, errCoreCommand) != "unconfirmed" {
			t.Fatal("transient inspection failure ended observation")
		}
		if attempt(false) != "ok" || attempt(true) != "error" || calls != 1 {
			t.Fatal("observation did not verify power independently of mutation")
		}
	}
}

func TestXrayEnableStagesCurrentSubscribersBeforeStart(t *testing.T) {
	dir := t.TempDir()
	d := xrayCoreDriver{socket: "/run/user/1000/docker.sock", stateDir: dir}
	local := xrayLocalState{Generation: 7, Status: "running", ImageVersion: "26.10.21", Config: syncFixture(syncClient(syncSubjectA))}
	previous, err := injectXrayControlAPI(local.Config, xrayControlSocket)
	if err != nil {
		t.Fatal(err)
	}
	path, err := privateXrayFile(dir, "config.json")
	if err != nil || writePrivateFile(path, previous) != nil {
		t.Fatal("runtime fixture missing")
	}
	// Ensure the only Docker call before enabling is offline candidate validation.
	check := "#!/bin/sh\ncase \"$*\" in *'run --rm '*'run -test -config '*) exit 0;; *) exit 1;; esac\n"
	if err = os.WriteFile(filepath.Join(dir, "docker"), []byte(check), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir)
	desired := xrayDesired{Action: "enable", Configured: true, Generation: 7, AppliedGeneration: 7, ImageVersion: local.ImageVersion,
		ManagedInboundTags: []string{"leased"}, Config: syncFixture(syncClient(syncSubjectB))}
	prepare := func(value xrayDesired) error {
		raw, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		return d.prepareXrayEnable(t.Context(), local, raw)
	}
	invalid := desired
	invalid.Generation++
	if prepare(invalid) == nil {
		t.Fatal("accepted wrong generation")
	}
	invalid = desired
	invalid.ManagedInboundTags = nil
	if prepare(invalid) == nil {
		t.Fatal("unscoped account change")
	}
	if err = prepare(desired); err != nil {
		t.Fatal(err)
	}
	active, err := os.ReadFile(path)
	if err != nil || strings.Contains(string(active), syncSubjectA) || !strings.Contains(string(active), syncSubjectB) {
		t.Fatal("stale runtime accounts")
	}
	saved, err := readXrayState(dir)
	if err != nil || saved.Generation != 7 || !sameJSON(saved.Config, desired.Config) {
		t.Fatal("stale local accounts")
	}
}
