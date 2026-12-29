package main

import (
	"context"
	"encoding/json"
	"net/http"
	"regexp"
	"strconv"
	"time"
)

const blazePeerUsageCapability = "blazecore.peer-usage.v1"

// Allow a full retiring directory alongside the new live peers.
const maxPeerUsageRows = 2 * 4096

var peerIdentity = regexp.MustCompile("^[0-9a-f]{32}$")

func (p peerLabels) valid() bool {
	return p == (peerLabels{}) || (blazeUUID.MatchString(p.Subject) && peerIdentity.MatchString(p.Device) && peerIdentity.MatchString(p.Peer))
}

func (m blazeManagement) supportsPeerTraffic(ctx context.Context) (bool, error) {
	var raw json.RawMessage
	if err := m.request(ctx, http.MethodGet, "/v1/runtime/capabilities", nil, &raw); err != nil {
		return false, err
	}
	var caps struct {
		Traffic uint64 `json:"traffic_stats"`
	}
	if json.Unmarshal(raw, &caps) != nil {
		return false, errBlazeRejected
	}
	return caps.Traffic == 1, nil
}

func (m blazeManagement) checkPeerAccounting(ctx context.Context, peers []blazePeer) error {
	if len(peers) == 0 {
		return nil // Withdrawal must remain possible without the stats API.
	}
	seen := make(map[string]bool, len(peers))
	for _, p := range peers {
		if p.Peer == "" || !p.peerLabels.valid() || seen[p.Peer] {
			return errBlazeRejected
		}
		seen[p.Peer] = true
	}
	supported, err := m.supportsPeerTraffic(ctx)
	if err != nil {
		return err
	}
	if !supported {
		return errBlazeUnsupported
	}
	return nil
}

type trafficDetail struct {
	peerLabels
	ID       uint64 `json:"id"`
	Inbound  string `json:"inbound_tag"`
	Protocol string `json:"protocol"`
	Basis    string `json:"byte_basis"`
	Upload   string `json:"uplink_bytes"`
	Download string `json:"downlink_bytes"`
}

type trafficPage struct {
	Epoch      string          `json:"epoch"`
	Generation uint64          `json:"generation"`
	Group      string          `json:"group_by"`
	Complete   bool            `json:"complete"`
	Next       *uint64         `json:"next_after"`
	Rows       []trafficDetail `json:"rows"`
}

// Retain only labels and the lease deadline until the last reading is sent.
func retiredTrafficLabels(previous, active []blazePeer, now int64) []blazePeer {
	current := make(map[string]bool, len(active))
	for _, p := range active {
		current[p.Peer] = true
	}
	var retired []blazePeer
	for _, p := range previous {
		if p.Peer != "" && p.Expires > now && !current[p.Peer] {
			retired = append(retired, blazePeer{peerLabels: p.peerLabels, Inbound: p.Inbound, Expires: p.Expires})
		}
	}
	return retired
}

// Drop final readings only after the complete report has been sent. A newer
// lease may have replaced the snapshot while the socket write was in flight.
func (d *blazeCoreDriver) peerUsageSent(payload map[string]any) {
	if payload["peer_usage"] == nil {
		return
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.peers != nil && d.peers.syncID == payload["peer_sync_id"] {
		d.peers.retired = nil
	}
}

// Only the peer overlay is accounted here. Proxy bytes already flow through access/scopes.
func (m blazeManagement) peerUsage(ctx context.Context, rt blazeRuntimeSnapshot, peers []blazePeer) ([]any, error) {
	owned := make(map[string]blazePeer, len(peers))
	for _, p := range peers {
		if p.Peer != "" {
			owned[p.Peer] = p
		}
	}
	if len(owned) == 0 {
		return nil, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	samples := make([]any, 0, len(owned))
	var after uint64
	for page := 0; page < 256; page++ {
		body := map[string]any{"epoch": rt.Epoch, "generation": *rt.Generation, "group_by": "detail", "limit": 1024, "after": after}
		var raw json.RawMessage
		if err := m.request(ctx, http.MethodPost, "/v1/traffic", body, &raw); err != nil {
			return nil, err
		}
		var result trafficPage
		if json.Unmarshal(raw, &result) != nil || !result.Complete || result.Rows == nil || result.Group != "detail" || result.Epoch != rt.Epoch || result.Generation != *rt.Generation {
			return nil, errBlazeConflict
		}
		for _, row := range result.Rows {
			if row.ID <= after {
				return nil, errBlazeRejected
			}
			after = row.ID
			p, ok := owned[row.Peer]
			if !ok || row.Protocol != "wireguard" && row.Protocol != "amneziawg" {
				continue
			}
			if row.Basis != "inner_ip" || p.peerLabels != row.peerLabels || p.Inbound != row.Inbound || len(samples) >= maxPeerUsageRows {
				return nil, errBlazeConflict
			}
			for _, counter := range []string{row.Upload, row.Download} {
				if value, err := blazeParseUint(counter); err != nil || value == ^uint64(0) {
					return nil, errBlazeRejected
				}
			}
			samples = append(samples, []any{row.Peer, strconv.FormatUint(row.ID, 10), row.Upload, row.Download})
		}
		if result.Next == nil {
			return samples, nil
		}
		if len(result.Rows) == 0 || *result.Next != after {
			return nil, errBlazeRejected
		}
	}
	return nil, errBlazeRejected
}
