package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
)

// This WSS capability means that the Node understands swap plans. Only the
// running Core's private capability response and preview can offer a swap.
const blazeSwapCapability = "blazecore.swap.v1"

var errBlazeUnsupported = errors.New("BlazeCore endpoint unavailable")
var errBlazeRestartRequired = fmt.Errorf("%w: restart required", errBlazeRejected)

// BlazeCore cannot stage a packet router through PUT /config, even when
// removing the last raw IP listener. Decide before activation, never retry
// a rejected or ambiguous PUT through a different management operation.
func hasBlazePacketRouter(doc map[string]any) bool {
	for _, inbound := range nativeMap(doc["inbounds"]) {
		protocol := nativeMap(nativeMap(inbound)["protocol"])
		if protocol["type"] == "wireguard" && protocol["traffic"] == "raw_ip" {
			return true
		}
	}
	return false
}

func packetRouterChange(before, after []byte) bool {
	var oldDoc, newDoc map[string]any
	return json.Unmarshal(before, &oldDoc) == nil && json.Unmarshal(after, &newDoc) == nil &&
		(hasBlazePacketRouter(oldDoc) || hasBlazePacketRouter(newDoc))
}

type blazeSwapRequest struct {
	Epoch      string                     `json:"epoch"`
	Generation uint64                     `json:"generation"`
	Config     map[string]json.RawMessage `json:"config"`
}

func (m blazeManagement) prepareSwap(ctx context.Context, current blazeRuntimeSnapshot, candidate []byte) (*blazeSwapRequest, error) {
	// Capabilities are additive. Decode only the advertised operations we use;
	// malformed responses, auth/transport failures and stale previews are not
	// grounds to silently select a file reload.
	var raw json.RawMessage
	err := m.request(ctx, http.MethodGet, "/v1/runtime/capabilities", nil, &raw)
	if errors.Is(err, errBlazeUnsupported) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var caps struct {
		Replace  bool `json:"replace"`
		Preview  bool `json:"preview"`
		Validate bool `json:"validate"`
		MaxBytes int  `json:"max_config_request_bytes"`
	}
	if json.Unmarshal(raw, &caps) != nil || string(raw) == "null" {
		return nil, errors.New("invalid BlazeCore capabilities")
	}
	if !caps.Replace || !caps.Preview || !caps.Validate {
		return nil, nil
	}
	request := &blazeSwapRequest{Epoch: current.Epoch, Generation: *current.Generation}
	if json.Unmarshal(candidate, &request.Config) != nil || request.Config == nil {
		return nil, errBlazeRejected
	}
	// The Core preserves omitted management. Never make the Node's local
	// management listener or bearer part of an operator replacement.
	delete(request.Config, "management")
	body, err := json.Marshal(request)
	if err != nil || (caps.MaxBytes > 0 && len(body) > caps.MaxBytes) {
		return nil, errBlazeRejected
	}
	var preview struct {
		Epoch           string   `json:"epoch"`
		Generation      uint64   `json:"generation"`
		Valid           bool     `json:"valid"`
		ChangedSections []string `json:"changed_sections"`
		Unchanged       bool     `json:"unchanged"`
	}
	if err = m.request(ctx, http.MethodPost, "/v1/runtime/config/preview", request, &preview); err != nil {
		return nil, err
	}
	if preview.Epoch != request.Epoch || preview.Generation != request.Generation {
		return nil, errBlazeConflict
	}
	if !preview.Valid {
		return nil, errBlazeRejected
	}
	return request, nil
}

func (m blazeManagement) swap(ctx context.Context, request *blazeSwapRequest) (uint64, error) {
	var receipt struct {
		Epoch      string `json:"epoch"`
		Generation uint64 `json:"generation"`
		Status     string `json:"status"`
		Dirty      bool   `json:"dirty"`
	}
	if err := m.request(ctx, http.MethodPut, "/v1/runtime/config", request, &receipt); err != nil {
		return 0, err
	}
	changed := receipt.Status == "" && receipt.Generation > request.Generation
	unchanged := receipt.Status == "unchanged" && receipt.Generation == request.Generation
	if receipt.Epoch != request.Epoch || !(changed || unchanged) {
		// A malformed success is ambiguous, not a confirmed rejection.
		return 0, errors.New("unconfirmed BlazeCore replacement")
	}
	return receipt.Generation, nil
}

func blazeSwapFailure(err error) string {
	switch {
	case errors.Is(err, errBlazeRestartRequired):
		return "profile_restart_required"
	case errors.Is(err, errBlazeConflict):
		return "stale_profile"
	case errors.Is(err, errBlazeRejected):
		return "profile_rejected"
	default:
		return "profile_unavailable"
	}
}
