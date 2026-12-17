package main

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

const oldXrayLiveAccount = "11111111-1111-4111-8111-111111111111"
const newXrayLiveAccount = "22222222-2222-4222-8222-222222222222"

func xrayLiveAccountFixture(account string) json.RawMessage {
	return json.RawMessage(`{"tag":"example-in","protocol":"vless","settings":{"decryption":"none","clients":[{"email":"` +
		account + `","id":"` + account + `"}]}}`)
}

func prepareXrayLiveAccounts(stage func(string, json.RawMessage) (string, error)) ([]xrayLiveStep, error) {
	before := map[string]json.RawMessage{"example-in": xrayLiveAccountFixture(oldXrayLiveAccount)}
	after := map[string]json.RawMessage{"example-in": xrayLiveAccountFixture(newXrayLiveAccount)}
	plan := xrayLivePlan{target: "unix:///private-test.sock", stage: stage}
	if err := plan.handlers("inbounds", "rmi", "adi", before, after); err != nil {
		return nil, err
	}
	if err := plan.routing(json.RawMessage(`{"routing":{"rules":[]}}`)); err != nil {
		return nil, err
	}
	return plan.steps, nil
}

func TestXrayLiveStagesInverseAndLaterCandidateBeforeAnyEffect(t *testing.T) {
	for _, blockedAt := range []int{1, 3} {
		dir := t.TempDir()
		path, err := privateXrayFile(dir, "live-7-"+strconv.Itoa(blockedAt)+".json.next")
		if err != nil {
			t.Fatal(err)
		}
		if err := os.Mkdir(path, 0700); err != nil {
			t.Fatal(err)
		}
		stage := newXrayLiveStager(dir, 7)
		err = runXrayLiveChange(context.Background(), func() ([]xrayLiveStep, error) {
			return prepareXrayLiveAccounts(stage)
		}, func(context.Context, ...string) error {
			t.Fatal("Xray runtime mutated despite failed private staging")
			return nil
		}, func() error {
			t.Fatal("config promoted despite failed private staging")
			return nil
		})
		var fileError *fs.PathError
		if !errors.As(err, &fileError) || !strings.Contains(err.Error(), "before runtime change") {
			t.Fatalf("stage %d: unexpected error: %v", blockedAt, err)
		}
	}
}

func TestXrayLiveAccountAndRoutingPlanUsesPrivateFilesAndValidInverses(t *testing.T) {
	dir := t.TempDir()
	stage := newXrayLiveStager(dir, 7)
	steps, err := prepareXrayLiveAccounts(stage)
	if err != nil {
		t.Fatal(err)
	}
	if len(steps) != 3 {
		t.Fatalf("want two account changes and one routing change, got %d", len(steps))
	}
	expect := []struct{ forward, inverse []string }{
		{[]string{"rmu", "-s", "unix:///private-test.sock", "-tag=example-in", oldXrayLiveAccount},
			[]string{"adu", "-s", "unix:///private-test.sock", "/etc/waylane-xray/live-7-1.json"}},
		{[]string{"adu", "-s", "unix:///private-test.sock", "/etc/waylane-xray/live-7-2.json"},
			[]string{"rmu", "-s", "unix:///private-test.sock", "-tag=example-in", newXrayLiveAccount}},
		{[]string{"adrules", "-s", "unix:///private-test.sock", "/etc/waylane-xray/live-7-3.json"},
			[]string{"adrules", "-s", "unix:///private-test.sock", "/etc/waylane-xray/config.json"}},
	}
	for i, step := range steps {
		if !slices.Equal(step.forward, expect[i].forward) || !slices.Equal(step.inverse, expect[i].inverse) {
			t.Fatalf("unexpected step %d: %+v", i, step)
		}
	}
	for i, account := range []string{oldXrayLiveAccount, newXrayLiveAccount} {
		file, _ := privateXrayFile(dir, "live-7-"+strconv.Itoa(i+1)+".json")
		info, err := os.Stat(file)
		if err != nil || info.Mode().Perm() != 0600 {
			t.Fatalf("staged account fixture must stay private: %v", err)
		}
		raw, err := os.ReadFile(file)
		expected := json.RawMessage(`{"inbounds":[` + string(xrayLiveAccountFixture(account)) + `]}`)
		if err != nil || !sameJSON(raw, expected) {
			t.Fatalf("incorrect staged account document %d: %v", i, err)
		}
	}
}

func TestXrayLivePromotionFailureKeepsPreviousConfigForRouteUndo(t *testing.T) {
	dir := t.TempDir()
	path, err := privateXrayFile(dir, "config.json")
	if err != nil {
		t.Fatal(err)
	}
	before := []byte(`{"routing":{"rules":[{"outboundTag":"old"}]}}`)
	after := []byte(`{"routing":{"rules":[{"outboundTag":"new"}]}}`)
	if err := writePrivateFile(path, before); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path+".next", 0700); err != nil {
		t.Fatal(err)
	}
	var calls []string
	err = runXrayLiveChange(context.Background(), func() ([]xrayLiveStep, error) {
		plan := xrayLivePlan{target: "unix:///private-test.sock", stage: newXrayLiveStager(dir, 9)}
		if err := plan.routing(after); err != nil {
			return nil, err
		}
		return plan.steps, nil
	}, func(_ context.Context, args ...string) error {
		calls = append(calls, args[len(args)-1])
		if args[len(args)-1] == "/etc/waylane-xray/config.json" {
			saved, err := os.ReadFile(path)
			if err != nil || !sameJSON(saved, before) {
				t.Fatalf("previous config unavailable to route undo: %v", err)
			}
		}
		return nil
	}, func() error { return writePrivateFile(path, after) })
	var fileError *fs.PathError
	if !errors.As(err, &fileError) || !strings.Contains(err.Error(), "rollback commands succeeded") {
		t.Fatalf("unexpected promotion result: %v", err)
	}
	if !slices.Equal(calls, []string{"/etc/waylane-xray/live-9-1.json", "/etc/waylane-xray/config.json"}) {
		t.Fatalf("unexpected route apply and inverse: %v", calls)
	}
}

func TestXrayLiveRollbackReportsOnlyKnownEffects(t *testing.T) {
	for _, tc := range []struct {
		name      string
		badApply  bool
		badUndo   bool
		wantCalls []string
	}{
		{"promotion_failed", false, false, []string{"rmu-old", "adu-new", "rmu-new", "adu-old"}},
		{"opaque_apply_failure", true, false, []string{"rmu-old", "adu-new", "adu-old"}},
		{"undo_failed", false, true, []string{"rmu-old", "adu-new", "rmu-new", "adu-old"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			testXrayLiveRollback(t, tc.badApply, tc.badUndo, tc.wantCalls)
		})
	}
}

func testXrayLiveRollback(t *testing.T, badApply, badUndo bool, wantCalls []string) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	failure := errors.New("simulated command failure after effect")
	var calls []string
	accounts := map[string]bool{"old": true}
	promoted := false
	plan := func() ([]xrayLiveStep, error) {
		return []xrayLiveStep{
			{forward: []string{"rmu", "old"}, inverse: []string{"adu", "old"}},
			{forward: []string{"adu", "new"}, inverse: []string{"rmu", "new"}},
		}, nil
	}
	run := func(callCtx context.Context, args ...string) error {
		calls = append(calls, strings.Join(args, "-"))
		if len(calls) > 2 {
			deadline, ok := callCtx.Deadline()
			if !ok || callCtx.Err() != nil || time.Until(deadline) > xrayLiveRollbackTimeout {
				t.Fatal("compensation does not have an independent bounded context")
			}
			if badUndo && len(calls) == 3 {
				return errors.New("simulated inverse rejection")
			}
		}
		if args[0] == "rmu" {
			delete(accounts, args[1])
		} else {
			accounts[args[1]] = true
		}
		if badApply && len(calls) == 2 {
			cancel()
			return failure
		}
		return nil
	}
	err := runXrayLiveChange(ctx, plan, run, func() error {
		promoted = true
		cancel()
		return failure
	})
	needInspection := badApply || badUndo
	if !errors.Is(err, failure) || strings.Contains(err.Error(), "operator inspection") != needInspection ||
		strings.Contains(err.Error(), "rollback commands succeeded") == needInspection {
		t.Fatalf("wrong rollback disposition (inspection %t): %v", needInspection, err)
	}
	if !slices.Equal(calls, wantCalls) || promoted == badApply || !accounts["old"] || accounts["new"] != needInspection {
		t.Fatalf("incorrect effects: calls=%v promoted=%t accounts=%v", calls, promoted, accounts)
	}
}
