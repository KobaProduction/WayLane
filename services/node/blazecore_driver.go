package main

// Experimental BlazeCore v0.1: a private SOCKS5 pilot, not subscription admission.
// Its JSON desired state, owned child and generations are independent of Xray.
import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sync"

	"google.golang.org/protobuf/types/known/structpb"
)

const blazeCoreID = "blazecore/default"
const blazeCapability = "blazecore.private-socks.v1"
const blazeConfigJSON = `[{"name":"waylane-blazecore-pilot","path":"/run/waylane-blazecore/proxy.sock","protocol":{"type":"socks","udp_enabled":false}}]`
const blazeMaxGeneration = 2147483647

var blazeImageRE = regexp.MustCompile(`^ghcr[.]io/arthurkoba/blazecore@sha256:[0-9a-f]{64}$`)

type blazeDesired struct {
	RegistryToken string          `json:"registry_token,omitempty"`
	Configured    bool            `json:"configured"`
	Generation    int             `json:"generation"`
	Action        string          `json:"action"`
	Image         string          `json:"image,omitempty"`
	Version       string          `json:"version,omitempty"`
	Config        json.RawMessage `json:"config,omitempty"`
}

type blazeState struct {
	LastGeneration    int    `json:"last_generation"`
	AppliedGeneration int    `json:"applied_generation"`
	RequestHash       string `json:"request_hash"`
	Image             string `json:"image,omitempty"`
	Version           string `json:"version,omitempty"`
	Status            string `json:"status"`
	ResultStatus      string `json:"result_status"`
	ErrorCode         string `json:"error_code,omitempty"`
}

type blazeEngine interface {
	Start(context.Context, int, string) error
	Stop(context.Context) error
	Healthy(context.Context, int, string) error
	Stopped(context.Context) error
}

type blazeCoreDriver struct {
	peers          *livePeerSet
	engine         blazeEngine
	stateDir       string
	mu             sync.Mutex
	accessReceipt  blazeSyncReceipt
	scopedReceipts map[string]blazeSyncReceipt
	replacementMu  sync.Mutex
}

func decodeBlazeDesired(payload *structpb.Struct) (blazeDesired, error) {
	var d blazeDesired
	if payload == nil {
		return d, errors.New("missing BlazeCore desired payload")
	}
	raw, err := json.Marshal(normalizeControlNumbers(payload.AsMap()))
	if err != nil || len(raw) > 4096 {
		return d, errors.New("invalid BlazeCore desired payload")
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&d); err != nil {
		return d, errors.New("invalid BlazeCore desired body")
	}
	if !d.Configured || d.Generation < 1 || d.Generation > blazeMaxGeneration {
		return d, errors.New("invalid BlazeCore generation")
	}
	switch d.Action {
	case "deploy":
		if !d.validRelease() || (d.RegistryToken != "" && (!d.officialImage() || !validPullToken(d.RegistryToken))) {
			return d, errors.New("BlazeCore requires an approved digest, valid version and exact private bootstrap configuration")
		}
		d.Config = json.RawMessage(blazeConfigForImage(d.Image))
	case "stop":
		if d.RegistryToken != "" || d.Image != "" || d.Version != "" || len(d.Config) != 0 {
			return d, errors.New("BlazeCore stop must not include image/version/config")
		}
	default:
		return d, errors.New("unsupported BlazeCore action")
	}
	return d, nil
}

func validBlazeConfig(raw json.RawMessage) bool { return validBlazeConfigForImage(raw, "") }

func validBlazeConfigForImage(raw json.RawMessage, image string) bool {
	// Strict equality of the decoded, canonical JSON structure avoids allowing
	// a public listener, custom outbound, file reference, TUN or controller.
	var actual, expected any
	if json.Unmarshal(raw, &actual) != nil || json.Unmarshal([]byte(blazeConfigForImage(image)), &expected) != nil {
		return false
	}
	a, err := json.Marshal(actual)
	if err != nil {
		return false
	}
	b, err := json.Marshal(expected)
	return err == nil && bytes.Equal(a, b)
}

func blazePrivateDir(dir string) (string, error) {
	if !filepath.IsAbs(dir) || filepath.Clean(dir) != dir {
		return "", errors.New("absolute private BlazeCore state required")
	}
	parent, err := os.Lstat(dir)
	if err != nil || !parent.IsDir() || parent.Mode().Perm()&0077 != 0 {
		return "", errors.New("invalid private Node state directory")
	}
	path := filepath.Join(dir, "blazecore")
	if err = os.Mkdir(path, 0700); err != nil && !errors.Is(err, os.ErrExist) {
		return "", err
	}
	info, err := os.Lstat(path)
	if err != nil || !info.IsDir() || info.Mode().Perm()&0077 != 0 {
		return "", errors.New("invalid private BlazeCore directory")
	}
	return path, nil
}

func readBlazeState(dir string) (blazeState, error) {
	var state blazeState
	base, err := blazePrivateDir(dir)
	if err != nil {
		return state, err
	}
	path := filepath.Join(base, "state.json")
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return state, nil
	}
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 || info.Size() > 4096 {
		return state, errors.New("invalid private BlazeCore state")
	}
	f, err := os.Open(path)
	if err != nil {
		return state, err
	}
	defer f.Close()
	decoder := json.NewDecoder(io.LimitReader(f, 4097))
	decoder.DisallowUnknownFields()
	if err = decoder.Decode(&state); err != nil {
		return blazeState{}, errors.New("invalid persisted BlazeCore state")
	}
	var trailing any
	if err = decoder.Decode(&trailing); err != io.EOF {
		return blazeState{}, errors.New("invalid trailing BlazeCore state data")
	}
	if state.LastGeneration < 1 || state.LastGeneration > blazeMaxGeneration ||
		state.AppliedGeneration < 0 || state.AppliedGeneration > state.LastGeneration ||
		!blazeDockerID.MatchString(state.RequestHash) {
		return blazeState{}, errors.New("invalid persisted BlazeCore generation")
	}
	switch state.Status {
	case "running", "stopped", "unknown":
	default:
		return blazeState{}, errors.New("invalid persisted BlazeCore status")
	}
	switch state.ResultStatus {
	case "running", "stopped":
		if state.Status != state.ResultStatus || state.AppliedGeneration != state.LastGeneration {
			return blazeState{}, errors.New("inconsistent applied BlazeCore state")
		}
	case "pending", "error":
		// A pending/failed action never claims its generation was applied.
		if state.AppliedGeneration >= state.LastGeneration {
			return blazeState{}, errors.New("inconsistent unapplied BlazeCore state")
		}
	default:
		return blazeState{}, errors.New("invalid persisted BlazeCore result")
	}
	if !state.validRelease() {
		return blazeState{}, errors.New("invalid running BlazeCore state")
	}
	return state, nil
}

func writeBlazePrivate(path string, data []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".blazecore-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(data); err != nil {
		f.Close()
		return err
	}
	if err = f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err = f.Close(); err != nil {
		return err
	}
	if err = os.Rename(f.Name(), path); err != nil {
		return err
	}
	dir, err := os.Open(filepath.Dir(path))
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}

func saveBlazeState(dir string, state blazeState) error {
	base, err := blazePrivateDir(dir)
	if err != nil {
		return err
	}
	raw, err := json.Marshal(state)
	if err != nil {
		return err
	}
	return writeBlazePrivate(filepath.Join(base, "state.json"), raw)
}

func blazeResult(code string) coreApplyResult {
	return coreApplyResult{Status: "error", ErrorCode: code}
}

func (d *blazeCoreDriver) ApplyDesired(ctx context.Context, message *controlEnvelope) (coreApplyResult, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if message == nil {
		return blazeResult("blazecore_invalid_envelope"), nil
	}
	if d.fencedArchiveLifecycle() {
		return blazeResult("blazecore_replacement_recovery_required"), nil
	}
	desired, err := decodeBlazeDesired(message.Payload)
	if err != nil {
		return blazeResult("blazecore_invalid_config"), nil
	}
	if message.CoreID != blazeCoreID || message.Generation != uint64(desired.Generation) || message.Operation != desired.Action {
		return blazeResult("blazecore_invalid_envelope"), nil
	}
	// A refreshed bearer must not change generation identity or enter the journal.
	if desired.RegistryToken != "" {
		ctx = context.WithValue(ctx, blazeGrantKey{}, desired.RegistryToken)
		desired.RegistryToken = ""
	}
	raw, err := json.Marshal(desired)
	if err != nil {
		return coreApplyResult{}, err
	}
	hash := sha256.Sum256(raw)
	requestHash := hex.EncodeToString(hash[:])
	state, err := readBlazeState(d.stateDir)
	if err != nil {
		return blazeResult("blazecore_state_unavailable"), nil
	}
	if desired.Generation < state.LastGeneration {
		return blazeResult("blazecore_stale_generation"), nil
	}
	if desired.Generation == state.LastGeneration {
		if state.RequestHash != requestHash {
			return blazeResult("blazecore_generation_conflict"), nil
		}
		if state.ResultStatus == "pending" {
			return blazeResult("blazecore_interrupted"), nil
		}
		return d.replayBlazeDesired(ctx, state)
	}
	if desired.officialImage() {
		return d.applyOfficialDeploy(ctx, desired, state, requestHash)
	}
	if desired.Action == "deploy" && state.Status != "" && state.Status != "stopped" {
		state.LastGeneration = desired.Generation
		state.RequestHash = requestHash
		state.ResultStatus = "error"
		state.ErrorCode = "blazecore_stop_required"
		if saveBlazeState(d.stateDir, state) != nil {
			return blazeResult("blazecore_state_unavailable"), nil
		}
		return blazeResult(state.ErrorCode), nil
	}
	// Record intent before Docker side effects. An interruption is not replayed
	// as success; an explicit newer stop safely reconciles the owned child.
	state.LastGeneration = desired.Generation
	state.RequestHash = requestHash
	state.ResultStatus = "pending"
	state.ErrorCode = ""
	state.Status = "unknown"
	if err = saveBlazeState(d.stateDir, state); err != nil {
		return blazeResult("blazecore_state_unavailable"), nil
	}
	if desired.Action == "deploy" {
		err = d.engine.Start(ctx, desired.Generation, desired.Image)
		if err == nil {
			err = d.engine.Healthy(ctx, desired.Generation, desired.Image)
		}
		if err == nil {
			state.Status = "running"
			state.Image = desired.Image
		}
	} else {
		err = d.engine.Stop(ctx)
		if err == nil {
			err = d.engine.Stopped(ctx)
		}
		if err == nil {
			state.Status = "stopped"
			state.Image = ""
			state.Version = ""
		}
	}
	if err != nil {
		state.ResultStatus = "error"
		state.ErrorCode = "blazecore_apply_failed"
	} else {
		state.AppliedGeneration = desired.Generation
		state.ResultStatus = state.Status
	}
	if err = saveBlazeState(d.stateDir, state); err != nil {
		return blazeResult("blazecore_state_unavailable"), nil
	}
	return coreApplyResult{Status: state.ResultStatus, ErrorCode: state.ErrorCode}, nil
}
