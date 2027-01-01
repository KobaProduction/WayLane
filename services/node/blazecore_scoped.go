package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

const blazeUsageCapability = "blazecore.inbound-usage.v1"
const blazeTaggedCapability = "blazecore.inbound-access.v1"
const blazeManagedPathCapability = "blazecore.managed-path.v1"

var blazeScopeName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$`)

func validScope(tag string) bool {
	return blazeScopeName.MatchString(tag) && !strings.HasPrefix(tag, "waylane-")
}

// Only fresh native document processes can switch mode. Existing processes
// retain their on-disk mode, including across profile swaps and restarts.
func taggedRelease(version string) bool {
	if !validBlazeOfficialVersion(version) {
		return false
	}
	major, minor, _ := strings.Cut(version, ".")
	number, err := strconv.Atoi(minor)
	return err == nil && (major != "0" || number >= 35)
}

func taggedDocument(raw []byte) ([]byte, error) {
	var doc map[string]any
	if json.Unmarshal(raw, &doc) != nil || doc["version"] != float64(1) {
		return nil, errBlazeNative
	}
	doc["managed_access"] = "tagged"
	return json.Marshal(doc)
}

// Panel chooses the transport stack. Bind one managed identity to one
// listener, never to an unrelated option, a sibling or a static account.
func managedLeafPath(protocol map[string]any) []string {
	path := []string{}
	for protocol != nil {
		if _, static := protocol["user_id"]; static {
			return nil
		}
		if _, static := protocol["users"]; static {
			return nil
		}
		var child map[string]any
		if value, ok := protocol["protocol"]; ok {
			child = nativeMap(value)
			if child == nil {
				return nil
			}
		}
		for key, value := range protocol {
			if !strings.HasSuffix(key, "_targets") {
				continue
			}
			targets := nativeMap(value)
			if child != nil || len(targets) != 1 {
				return nil
			}
			for name, target := range targets {
				child = nativeMap(nativeMap(target)["protocol"])
				if child == nil {
					return nil
				}
				path = append(path, key, name)
			}
		}
		if protocol["managed_users"] == true && child == nil && nativeString(protocol["type"]) != "" {
			return path
		}
		path = append(path, "protocol")
		protocol = child
	}
	return nil
}

func managedScopes(raw []byte) ([]string, bool, error) {
	var doc map[string]any
	if json.Unmarshal(raw, &doc) != nil {
		return nil, false, errBlazeNative
	}
	tagged := doc["managed_access"] == "tagged"
	tags := []string{}
	for name, value := range nativeMap(doc["inbounds"]) {
		if strings.HasPrefix(name, "waylane-") {
			continue
		}
		protocol := nativeMap(nativeMap(value)["protocol"])
		path := managedLeafPath(protocol)
		if !operatorProtocolAllowed(protocol, path) {
			return nil, false, errBlazeNative
		}
		if path == nil {
			continue
		}
		if !validScope(name) || len(tags) >= 63 {
			return nil, false, errBlazeNative
		}
		tags = append(tags, name)
	}
	return tags, tagged, nil
}

func preserveManagedAccess(base string, candidate []byte) ([]byte, error) {
	previous, err := readReplacementConfig(base)
	if err != nil {
		return nil, err
	}
	// Legacy files contain an array. Let the existing native preview report
	// restart_required for them instead of misclassifying the editor input.
	if bytes.HasPrefix(bytes.TrimSpace(previous), []byte("[")) && json.Valid(previous) {
		return candidate, nil
	}
	_, tagged, err := managedScopes(previous)
	if err != nil {
		return nil, err
	}
	tags, _, err := managedScopes(candidate)
	if err != nil {
		return nil, err
	}
	if tagged {
		return taggedDocument(candidate)
	}
	if len(tags) > 0 {
		return nil, errBlazeUnsupported
	}
	return candidate, nil
}

func (m blazeManagement) checkedDocument(ctx context.Context, base string, candidate []byte, public bool) ([]byte, error) {
	raw, err := preserveManagedAccess(base, candidate)
	if err != nil {
		return nil, err
	}
	names, tagged, err := managedScopes(raw)
	if err != nil {
		return nil, err
	}
	if tagged && public || len(names) != 0 && (!tagged || m.confirmScoped(ctx) != nil) {
		return nil, errBlazeUnsupported
	}
	return raw, nil
}

func (m blazeManagement) confirmScoped(ctx context.Context) error {
	return m.requireCapabilities(ctx, map[string]int{"scoped_inbound_access": 1})
}

func (m blazeManagement) requireCapabilities(ctx context.Context, required map[string]int) error {
	if len(required) == 0 {
		return nil
	}
	var caps map[string]json.RawMessage
	if err := m.request(ctx, http.MethodGet, "/v1/runtime/capabilities", nil, &caps); err != nil {
		return err
	}
	for name, version := range required {
		var actual int
		if name == "" || version < 1 || json.Unmarshal(caps[name], &actual) != nil || actual != version {
			return errBlazeUnsupported
		}
	}
	return nil
}

func (m blazeManagement) scopeSnapshot(ctx context.Context, tag string, runtime blazeRuntimeSnapshot) (blazeAccessSnapshot, error) {
	var out blazeAccessSnapshot
	if !validScope(tag) || runtime.Generation == nil {
		return out, errBlazeRejected
	}
	var wire struct {
		Tag        string                 `json:"tag"`
		Generation uint64                 `json:"generation"`
		Epoch      string                 `json:"epoch"`
		Revision   *uint64                `json:"revision"`
		Subjects   []blazeSubjectSnapshot `json:"subjects"`
	}
	if err := m.request(ctx, http.MethodGet, "/v1/inbound-access/"+tag, nil, &wire); err != nil {
		return out, err
	}
	if wire.Tag != tag || wire.Generation != *runtime.Generation || wire.Epoch != runtime.Epoch || wire.Revision == nil || wire.Subjects == nil || len(wire.Subjects) > 4096 {
		return out, errBlazeConflict
	}
	return blazeAccessSnapshot{Tag: tag, Generation: wire.Generation, Epoch: wire.Epoch, Revision: *wire.Revision, Subjects: wire.Subjects}, nil
}

func (m blazeManagement) replaceScope(ctx context.Context, prior blazeAccessSnapshot, grants []blazeGrant) error {
	if !validScope(prior.Tag) || prior.Generation == 0 || !blazeUUID.MatchString(prior.Epoch) || grants == nil || len(grants) > maxBlazeGrants || prior.Revision == ^uint64(0) {
		return errBlazeRejected
	}
	var out struct {
		Tag        string  `json:"tag"`
		Generation uint64  `json:"generation"`
		Epoch      string  `json:"epoch"`
		Revision   *uint64 `json:"revision"`
		Replay     *bool   `json:"replay"`
	}
	body := map[string]any{"epoch": prior.Epoch, "generation": prior.Generation, "revision": prior.Revision,
		"change": map[string]any{"op": "replace", "grants": grants}}
	if err := m.request(ctx, http.MethodPost, "/v1/inbound-access/"+prior.Tag, body, &out); err != nil {
		return err
	}
	if out.Tag != prior.Tag || out.Generation != prior.Generation || out.Epoch != prior.Epoch || out.Revision == nil || *out.Revision != prior.Revision+1 || out.Replay == nil {
		return errors.New("unconfirmed scoped access receipt")
	}
	return nil
}

func (d *blazeCoreDriver) scopeNames(state blazeState) ([]string, bool, error) {
	if !taggedRelease(state.Version) {
		return nil, false, nil
	}
	base := filepath.Join(d.stateDir, "blazecore", fmt.Sprintf("g-%d", state.AppliedGeneration))
	raw, err := readReplacementConfig(base)
	if err != nil {
		return nil, false, err
	}
	return managedScopes(raw)
}

func (d *blazeCoreDriver) replaceScoped(ctx context.Context, state blazeState, m blazeManagement, prior blazeAccessSnapshot, grants []blazeGrant, message *controlEnvelope) error {
	names, tagged, err := d.scopeNames(state)
	if err != nil || !tagged || m.confirmScoped(ctx) != nil {
		return errBlazeUnsupported
	}
	for _, tag := range names {
		if tag != prior.Tag {
			continue
		}
		if err = m.replaceScope(ctx, prior, grants); err != nil {
			return err
		}
		if d.scopedReceipts == nil {
			d.scopedReceipts = map[string]blazeSyncReceipt{}
		}
		d.scopedReceipts[tag] = blazeSyncReceipt{ID: message.Payload.GetFields()["sync_id"].GetStringValue(), Epoch: prior.Epoch, Revision: prior.Revision + 1, Generation: prior.Generation}
		return nil
	}
	return errBlazeRejected
}

func (d *blazeCoreDriver) reportScopes(ctx context.Context, state blazeState, m blazeManagement, runtime blazeRuntimeSnapshot, payload map[string]any) error {
	names, tagged, err := d.scopeNames(state)
	if err != nil || !tagged {
		return err
	}
	if err = m.confirmScoped(ctx); err != nil {
		return err
	}
	scopes := map[string]any{}
	current := map[string]blazeSyncReceipt{}
	bindings := 0
	for _, tag := range names {
		snapshot, err := m.scopeSnapshot(ctx, tag, runtime)
		if err != nil {
			return err
		}
		entry := map[string]any{"revision": strconv.FormatUint(snapshot.Revision, 10), "active": len(snapshot.Subjects)}
		if r := d.scopedReceipts[tag]; r.ID != "" && r.Epoch == runtime.Epoch && r.Generation == snapshot.Generation && r.Revision == snapshot.Revision {
			entry["applied_sync_id"] = r.ID
			current[tag] = r
			bindings += len(snapshot.Subjects)
			if bindings <= 4096 {
				entry["usage"] = scopeCounters(snapshot.Subjects)
			}
		}
		scopes[tag] = entry
	}
	d.scopedReceipts = current
	payload["scopes"] = scopes
	return nil
}

// Keep byte counters exact across Protobuf Struct's double-only number type.
func scopeCounters(subjects []blazeSubjectSnapshot) []any {
	rows := make([]any, 0, len(subjects))
	for _, s := range subjects {
		if s.ExpiresAt != nil {
			rows = append(rows, []any{s.Subject, s.Upload, s.Download, strconv.FormatUint(*s.ExpiresAt, 10)})
		}
	}
	return rows
}

func omitScopeUsage(payload map[string]any) {
	scopes, _ := payload["scopes"].(map[string]any)
	for _, scope := range scopes {
		if entry, ok := scope.(map[string]any); ok {
			delete(entry, "usage")
		}
	}
}
