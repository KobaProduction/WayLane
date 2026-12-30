package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"slices"
)

var errPeerWriteConflict = fmt.Errorf("peer write rejected: %w", errBlazeConflict)

const peerDirectoryPath = "/v1/wireguard-peers"

type peerServer struct {
	ID       string  `json:"server_id"`
	Tag      string  `json:"tag"`
	Protocol string  `json:"protocol"`
	Traffic  string  `json:"traffic"`
	Revision *uint64 `json:"revision"`
}

func (server peerServer) matchesTraffic(mode string) bool {
	// Older directories omit the mode and support only tcp_udp.
	switch mode {
	case "", "tcp_udp":
		return server.Traffic == "" || server.Traffic == "tcp_udp"
	case "raw_ip":
		return server.Traffic == "raw_ip"
	default:
		return false
	}
}

type peerDirectory struct {
	Epoch      string       `json:"epoch"`
	Generation uint64       `json:"generation"`
	Servers    []peerServer `json:"servers"`
}

type peerLabels struct {
	Subject string `json:"subject_id,omitempty"`
	Device  string `json:"device_id,omitempty"`
	Peer    string `json:"peer_id,omitempty"`
}

type peerEntry struct {
	peerLabels
	Public    string   `json:"public_key"`
	Addresses []string `json:"allowed_ips"`
	Endpoint  string   `json:"endpoint,omitempty"`
	Keepalive uint16   `json:"persistent_keepalive,omitempty"`
}

type peerRecord struct {
	peerEntry
	PSK bool `json:"has_pre_shared_key"`
}

type peerVersion struct {
	Epoch      string  `json:"epoch"`
	Generation uint64  `json:"generation"`
	Server     string  `json:"server_id"`
	Revision   *uint64 `json:"revision"`
}

type peerSnapshot struct {
	peerVersion
	Traffic string       `json:"traffic"`
	Peers   []peerRecord `json:"peers"`
}

type peerDelta struct {
	peerVersion
	Upsert []peerEntry `json:"upsert,omitempty"`
	Revoke []string    `json:"revoke,omitempty"`
}

type peerCapabilities struct {
	Peers   *uint64 `json:"wireguard_peers"`
	RawIP   uint64  `json:"wireguard_peers_raw_ip"`
	Traffic uint64  `json:"traffic_stats"`
}

func (m blazeManagement) peerCapabilities(ctx context.Context) (peerCapabilities, error) {
	var caps peerCapabilities
	var raw json.RawMessage
	if err := m.request(ctx, http.MethodGet, "/v1/runtime/capabilities", nil, &raw); err != nil {
		return caps, err
	}
	if err := json.Unmarshal(raw, &caps); err != nil || string(raw) == "null" {
		return caps, errBlazeRejected
	}
	return caps, nil
}

func (m blazeManagement) peerDirectory(ctx context.Context, rt blazeRuntimeSnapshot) ([]peerServer, error) {
	var result peerDirectory
	if err := m.request(ctx, http.MethodGet, peerDirectoryPath, nil, &result); err != nil {
		return nil, err
	}
	if result.Epoch != rt.Epoch || result.Generation != *rt.Generation || result.Servers == nil {
		return nil, errBlazeConflict
	}
	ids := make(map[string]bool)
	for _, server := range result.Servers {
		if server.ID == "" || server.ID == "." || server.ID == ".." || ids[server.ID] {
			return nil, errBlazeConflict
		}
		ids[server.ID] = true
	}
	return result.Servers, nil
}

func (m blazeManagement) peerState(ctx context.Context, rt blazeRuntimeSnapshot, id string, delta *peerDelta) (peerSnapshot, error) {
	var result peerSnapshot
	path := peerDirectoryPath + "/" + url.PathEscape(id)
	method := http.MethodGet
	var body any
	if delta != nil {
		method, body = http.MethodPost, delta
	}
	if err := m.request(ctx, method, path, body, &result); err != nil {
		if delta != nil && err == errBlazeConflict {
			return result, errPeerWriteConflict
		}
		return result, err
	}
	if result.Epoch != rt.Epoch || result.Generation != *rt.Generation || result.Server != id ||
		result.Revision == nil || result.Peers == nil {
		return result, errBlazeConflict
	}
	if delta != nil && *result.Revision != *delta.Revision+1 {
		return result, errBlazeConflict
	}
	return result, nil
}

func (d peerDelta) empty() bool { return len(d.Upsert) == 0 && len(d.Revoke) == 0 }

// Only change keys that Node recorded before its POST. A key taken over
// by the static profile is no longer ours, even if its old receipt was lost.
func (target peerTarget) diff(snapshot peerSnapshot) (peerDelta, error) {
	delta := peerDelta{peerVersion: snapshot.peerVersion}
	if target.traffic != snapshot.Traffic {
		return delta, errBlazeConflict
	}
	found := make(map[string]bool)
	for _, record := range snapshot.Peers {
		key := record.Public
		if key == "" || found[key] {
			return delta, errBlazeConflict
		}
		found[key] = true
		entry, wanted := target.want[key]
		if !target.owned[key] || target.static[key] {
			if wanted {
				return delta, errBlazeConflict
			}
			continue
		}
		if !wanted {
			delta.Revoke = append(delta.Revoke, key)
		} else if record.peerLabels != entry.peerLabels || !slices.Equal(entry.Addresses, record.Addresses) || record.PSK || record.Endpoint != entry.Endpoint || record.Keepalive != entry.Keepalive {
			delta.Upsert = append(delta.Upsert, entry)
		}
	}
	for key, entry := range target.want {
		if !found[key] {
			delta.Upsert = append(delta.Upsert, entry)
		}
	}
	return delta, nil
}
