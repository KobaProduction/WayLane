package main

// Xray live control runs exclusively from the Agent through its own private
// rootless Docker socket. New children use a private Unix socket; existing
// legacy children retain their materialized loopback API until replacement.
import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"reflect"
	"sort"
	"time"
)

const xrayControlTag = "waylane-agent-control"

var errLiveRequiresRestart = errors.New("Xray process requires an explicit core restart to enable this change")

func injectXrayControlAPI(raw json.RawMessage, address string) (json.RawMessage, error) {
	return materializeXrayControl(raw, address, true)
}

// A running process cannot change policy through HandlerService. Match the
// complete installed document before retaining its original counter settings.
func installedXrayPolicy(active, previous json.RawMessage, address string) (bool, error) {
	for _, online := range []bool{true, false} {
		expected, err := materializeXrayControl(previous, address, online)
		if err != nil {
			return false, err
		}
		if sameJSON(active, expected) {
			return online, nil
		}
	}
	return false, errLiveRequiresRestart
}

// Old installations injected TLS files into runtime inbounds only. Compare
// static fields here and let applyXrayLive validate the actual inbound changes.
func liveXrayCandidate(path string, desired json.RawMessage, address string) (json.RawMessage, error) {
	active, err := os.ReadFile(path)
	var old, next map[string]json.RawMessage
	if err != nil || json.Unmarshal(active, &old) != nil {
		return nil, errLiveRequiresRestart
	}
	for _, online := range []bool{true, false} {
		candidate, err := materializeXrayControl(desired, address, online)
		if err != nil {
			return nil, err
		}
		if json.Unmarshal(candidate, &next) == nil && checkLiveFields(old, next) == nil {
			return candidate, nil
		}
	}
	return nil, errLiveRequiresRestart
}

func materializeXrayControl(raw json.RawMessage, address string, online bool) (json.RawMessage, error) {
	if err := validateXrayControlAddress(address); err != nil {
		return nil, err
	}
	var config map[string]any
	if err := json.Unmarshal(raw, &config); err != nil {
		return nil, err
	}
	if config == nil {
		return nil, errors.New("empty Xray config")
	}
	expected := map[string]any{
		"tag": xrayControlTag, "listen": address,
		"services": xrayControlServices,
	}
	if existing, ok := config["api"]; ok {
		b, _ := json.Marshal(existing)
		a, _ := json.Marshal(expected)
		var existingNormalized, expectedNormalized any
		_ = json.Unmarshal(b, &existingNormalized)
		_ = json.Unmarshal(a, &expectedNormalized)
		if !reflect.DeepEqual(existingNormalized, expectedNormalized) {
			return nil, errors.New("Xray API settings are reserved for the private Agent")
		}
	}
	config["api"] = expected
	// Managed Xray always supplies read-only user counters. Preserve the
	// administrator's other policy settings and levels, never reset counters.
	if _, err := configObject(config, "stats"); err != nil {
		return nil, err
	}
	policy, err := configObject(config, "policy")
	if err != nil {
		return nil, err
	}
	levels, err := configObject(policy, "levels")
	if err != nil {
		return nil, err
	}
	if _, err = configObject(levels, "0"); err != nil {
		return nil, err
	}
	for key := range levels {
		level, err := configObject(levels, key)
		if err != nil {
			return nil, err
		}
		level["statsUserUplink"] = true
		level["statsUserDownlink"] = true
		if online {
			level["statsUserOnline"] = true
		}
	}
	return json.Marshal(config)
}

// configObject fills an absent object without erasing any existing fields.
func configObject(parent map[string]any, key string) (map[string]any, error) {
	if value, exists := parent[key]; exists && value != nil {
		object, ok := value.(map[string]any)
		if !ok {
			return nil, fmt.Errorf("Xray %s must be an object", key)
		}
		return object, nil
	}
	object := map[string]any{}
	parent[key] = object
	return object, nil
}

func xrayTags(config map[string]json.RawMessage, field string) (map[string]json.RawMessage, error) {
	var entries []json.RawMessage
	if err := json.Unmarshal(config[field], &entries); err != nil {
		return nil, fmt.Errorf("invalid Xray %s", field)
	}
	result := make(map[string]json.RawMessage, len(entries))
	for _, v := range entries {
		var obj struct {
			Tag string `json:"tag"`
		}
		if err := json.Unmarshal(v, &obj); err != nil || obj.Tag == "" || len(obj.Tag) > 128 {
			return nil, fmt.Errorf("live %s requires a unique tagged object", field)
		}
		if _, ok := result[obj.Tag]; ok {
			return nil, fmt.Errorf("duplicate live %s tag", field)
		}
		result[obj.Tag] = v
	}
	return result, nil
}
func sortedKeys(values map[string]json.RawMessage) []string {
	result := make([]string, 0, len(values))
	for tag := range values {
		result = append(result, tag)
	}
	sort.Strings(result)
	return result
}
func sameJSON(a, b json.RawMessage) bool {
	var av, bv any
	if json.Unmarshal(a, &av) != nil || json.Unmarshal(b, &bv) != nil {
		return bytes.Equal(a, b)
	}
	return reflect.DeepEqual(av, bv)
}

// Dynamic operations are scoped to routing/inbounds/outbounds; changes to API,
// stats, policy, log, metrics, DNS and other runtime modules require an explicit
// user-approved rolling/restart operation, never a hidden Xray restart.
func checkLiveFields(old, next map[string]json.RawMessage) error {
	for k, v := range next {
		if k == "routing" || k == "inbounds" || k == "outbounds" {
			continue
		}
		if !sameJSON(v, old[k]) {
			return errLiveRequiresRestart
		}
	}
	for k := range old {
		if k == "routing" || k == "inbounds" || k == "outbounds" {
			continue
		}
		if _, ok := next[k]; !ok {
			return errLiveRequiresRestart
		}
	}
	return nil
}

// usersOnlyDelta keeps all other users' listeners and active connections
// intact. Xray's HandlerService supports these four protocols; SOCKS
// deliberately falls back to replacing that one inbound handler.
func usersOnlyDelta(before, after json.RawMessage) (string, []json.RawMessage, []json.RawMessage, bool) {
	var old, newer map[string]any
	if json.Unmarshal(before, &old) != nil || json.Unmarshal(after, &newer) != nil {
		return "", nil, nil, false
	}
	oldSettings, ok1 := old["settings"].(map[string]any)
	newSettings, ok2 := newer["settings"].(map[string]any)
	protocol, _ := old["protocol"].(string)
	if !ok1 || !ok2 || protocol != newer["protocol"] {
		return "", nil, nil, false
	}
	switch protocol {
	case "vless", "vmess", "trojan", "shadowsocks":
	default:
		return "", nil, nil, false
	}
	oldClone, newClone := cloneLiveConfig(old), cloneLiveConfig(newer)
	if oldClone == nil || newClone == nil {
		return "", nil, nil, false
	}
	oldClone["settings"].(map[string]any)["clients"] = nil
	newClone["settings"].(map[string]any)["clients"] = nil
	if !reflect.DeepEqual(oldClone, newClone) {
		return "", nil, nil, false
	}
	oldList, ok1 := oldSettings["clients"].([]any)
	newList, ok2 := newSettings["clients"].([]any)
	if !ok1 || !ok2 {
		return "", nil, nil, false
	}
	indexed := func(list []any) (map[string]json.RawMessage, bool) {
		result := make(map[string]json.RawMessage)
		for _, raw := range list {
			obj, ok := raw.(map[string]any)
			if !ok {
				return nil, false
			}
			email, ok := obj["email"].(string)
			if !ok || email == "" || len(email) > 128 {
				return nil, false
			}
			if _, exists := result[email]; exists {
				return nil, false
			}
			encoded, err := json.Marshal(obj)
			if err != nil {
				return nil, false
			}
			result[email] = encoded
		}
		return result, true
	}
	older, ok1 := indexed(oldList)
	newEntries, ok2 := indexed(newList)
	if !ok1 || !ok2 {
		return "", nil, nil, false
	}
	toRemove, toAdd := []json.RawMessage{}, []json.RawMessage{}
	tags := map[string]bool{}
	for tag := range older {
		tags[tag] = true
	}
	for tag := range newEntries {
		tags[tag] = true
	}
	ordered := make([]string, 0, len(tags))
	for tag := range tags {
		ordered = append(ordered, tag)
	}
	sort.Strings(ordered)
	for _, tag := range ordered {
		a, b := older[tag], newEntries[tag]
		if sameJSON(a, b) {
			continue
		}
		if len(a) > 0 {
			toRemove = append(toRemove, a)
		}
		if len(b) > 0 {
			toAdd = append(toAdd, b)
		}
	}
	return protocol, toRemove, toAdd, true
}

func cloneLiveConfig(obj map[string]any) map[string]any {
	encoded, err := json.Marshal(obj)
	if err != nil {
		return nil
	}
	var result map[string]any
	if json.Unmarshal(encoded, &result) != nil {
		return nil
	}
	return result
}

func makeUserDeltaInbound(original, jsonUser json.RawMessage) json.RawMessage {
	var inbound map[string]any
	if json.Unmarshal(original, &inbound) != nil {
		return nil
	}
	if settings, ok := inbound["settings"].(map[string]any); ok {
		var user any
		_ = json.Unmarshal(jsonUser, &user)
		settings["clients"] = []any{user}
	}
	result, _ := json.Marshal(inbound)
	return result
}

func applyXrayLive(ctx context.Context, socket, dir string, current xrayLocalState,
	desired xrayDesired, newRuntime json.RawMessage) error {
	if current.ImageVersion != desired.ImageVersion {
		return errLiveRequiresRestart
	}
	// The last desired operation can have failed while the old Xray process
	// still serves traffic. Inspect the actual running child.
	inspectCtx, stop := context.WithTimeout(ctx, 7*time.Second)
	defer stop()
	running, inspectErr := exec.CommandContext(inspectCtx, "docker", "--host", "unix://"+socket,
		"inspect", "--format", "{{.State.Running}}", xrayChildName).Output()
	if inspectErr != nil || string(bytes.TrimSpace(running)) != "true" {
		return errLiveRequiresRestart
	}
	configFile, err := privateXrayFile(dir, "config.json")
	if err != nil {
		return err
	}
	before, err := os.ReadFile(configFile)
	if err != nil {
		return errLiveRequiresRestart
	}
	var old, next map[string]json.RawMessage
	if json.Unmarshal(before, &old) != nil || json.Unmarshal(newRuntime, &next) != nil {
		return errors.New("live Xray config malformed")
	}
	address, oldErr := xrayControlAddressFromConfig(old)
	nextAddress, nextErr := xrayControlAddressFromConfig(next)
	if oldErr != nil || nextErr != nil || address != nextAddress {
		return errLiveRequiresRestart
	}
	if err := checkLiveFields(old, next); err != nil {
		return err
	}
	oldInbound, err := xrayTags(old, "inbounds")
	if err != nil {
		return errLiveRequiresRestart
	}
	nextInbound, err := xrayTags(next, "inbounds")
	if err != nil {
		return errLiveRequiresRestart
	}
	oldOutbound, err := xrayTags(old, "outbounds")
	if err != nil {
		return errLiveRequiresRestart
	}
	nextOutbound, err := xrayTags(next, "outbounds")
	if err != nil {
		return errLiveRequiresRestart
	}
	if len(nextInbound) > 128 || len(nextOutbound) > 128 {
		return errors.New("too many Xray handler changes")
	}
	// Use only the private child API and the fixed read-only config mount.
	target := xrayControlTarget(address)
	run := func(callCtx context.Context, args ...string) error {
		call := append([]string{"exec", xrayChildName, "/usr/local/bin/xray", "api"}, args...)
		return dockerXray(callCtx, socket, 12*time.Second, call...)
	}
	stage := newXrayLiveStager(dir, desired.Generation)
	return runXrayLiveChange(ctx, func() ([]xrayLiveStep, error) {
		plan := xrayLivePlan{target: target, stage: stage}
		if err := plan.handlers("outbounds", "rmo", "ado", oldOutbound, nextOutbound); err != nil {
			return nil, err
		}
		if err := plan.handlers("inbounds", "rmi", "adi", oldInbound, nextInbound); err != nil {
			return nil, err
		}
		if !sameJSON(old["routing"], next["routing"]) {
			if err := plan.routing(newRuntime); err != nil {
				return nil, err
			}
		}
		return plan.steps, nil
	}, run, func() error { return writePrivateFile(configFile, newRuntime) })
}
