package main

// Panel-owned peers form a volatile overlay on the operator-confirmed document.
// Never put subscriber material in the profile, rollback file or bootstrap.
import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"net/netip"
	"strconv"
	"time"
)

const blazePeerSiteCapability = "blazecore.peer-site.v1"
const blazePeerCapability = "blazecore.wireguard-peers.v2"

type peerSite struct {
	Revision  uint64 `json:"revision"`
	Endpoint  string `json:"endpoint"`
	Keepalive uint16 `json:"persistent_keepalive"`
}

// Check the command shape only. The Panel owns network eligibility and
// route allocation. Delegation requires an explicit site grant.
func (peer blazePeer) validBinding() bool {
	if peer.Site != nil {
		if peer.Peer == "" {
			return false
		}
		if peer.Site.Endpoint != "" {
			if _, err := netip.ParseAddrPort(peer.Site.Endpoint); err != nil {
				return false
			}
		}
	}
	for i, cidr := range peer.Addresses {
		prefix, err := netip.ParsePrefix(cidr)
		if err != nil || prefix != prefix.Masked() || (peer.Site == nil || i == 0) && !prefix.IsSingleIP() {
			return false
		}
	}
	return len(peer.Addresses) > 0 && len(peer.Addresses) <= 16
}

type blazePeer struct {
	peerLabels
	Inbound   string    `json:"inbound"`
	Public    string    `json:"public_key"`
	Addresses []string  `json:"allowed_ips"`
	Expires   int64     `json:"expires_at"`
	Site      *peerSite `json:"site,omitempty"`
}

type blazePeerSync struct {
	Epoch      string      `json:"epoch"`
	Generation string      `json:"runtime_generation"`
	Revision   string      `json:"profile_revision"`
	ID         string      `json:"sync_id"`
	Peers      []blazePeer `json:"peers"`
	Part       int         `json:"part"`
	Parts      int         `json:"parts"`
}

func decodePeerSync(message *controlEnvelope, now time.Time) (blazePeerSync, error) {
	var wire blazePeerSync
	if message == nil || message.Payload == nil || message.CoreID != blazeCoreID || message.Kind != blazeSyncKind || message.Operation != "peers" || message.Generation == 0 {
		return wire, errBlazeRejected
	}
	raw, err := message.Payload.MarshalJSON()
	if err != nil || len(raw) > maxControlFrameBytes {
		return wire, errBlazeRejected
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if dec.Decode(&wire) != nil || !blazeUUID.MatchString(wire.Epoch) || !blazeUUID.MatchString(wire.ID) || wire.Peers == nil ||
		wire.Parts < 1 || wire.Parts > 8 || wire.Part < 1 || wire.Part > wire.Parts || len(wire.Peers) > 512 ||
		(wire.Part < wire.Parts && len(wire.Peers) != 512) || (wire.Parts > 1 && len(wire.Peers) == 0) {
		return wire, errBlazeRejected
	}
	for _, peer := range wire.Peers {
		key, err := base64.StdEncoding.Strict().DecodeString(peer.Public)
		if err != nil || len(key) != 32 || base64.StdEncoding.EncodeToString(key) != peer.Public || bytes.Equal(key, make([]byte, 32)) ||
			!peer.peerLabels.valid() || !peer.validBinding() || peer.Inbound == "" || len(peer.Inbound) > 128 ||
			peer.Expires <= now.Unix() || peer.Expires > now.Unix()+maxBlazeLeaseSeconds {
			return wire, errBlazeRejected
		}
	}
	return wire, nil
}

// Scoped to one WSS reader. Disconnects discard the incomplete snapshot.
type peerAssembly struct {
	generation uint64
	pending    blazePeerSync
}

func (a *peerAssembly) accept(msg *controlEnvelope, now time.Time) (*blazePeerSync, error) {
	part, err := decodePeerSync(msg, now)
	if err != nil {
		*a = peerAssembly{}
		return nil, err
	}
	old, previousGeneration := a.pending, a.generation
	*a = peerAssembly{}
	if part.Part > 1 {
		if old.Part+1 != part.Part || old.Parts != part.Parts || old.ID != part.ID ||
			old.Epoch != part.Epoch || old.Generation != part.Generation || old.Revision != part.Revision ||
			previousGeneration != msg.Generation {
			return nil, errBlazeConflict
		}
		part.Peers = append(old.Peers, part.Peers...)
	}
	if part.Part < part.Parts {
		a.generation, a.pending = msg.Generation, part
		return nil, nil
	}
	for _, peer := range part.Peers {
		if peer.Expires <= now.Unix() {
			return nil, errBlazeRejected
		}
	}
	return &part, nil
}

// Bind a Panel grant to the actual listener without taking ownership of
// keys in the installed document.
func peerListener(inbound any) (map[string]any, peerKeys, error) {
	item := nativeMap(inbound)
	protocol := nativeMap(item["protocol"])
	peers, ok := protocol["peers"].([]any)
	if protocol["type"] != "wireguard" || item["listen"] == nil || protocol["peer_client_chain"] != nil || !ok {
		return nil, nil, errBlazeRejected
	}
	keys := peerKeys{}
	for _, raw := range peers {
		key := nativeString(nativeMap(raw)["public_key"])
		if key == "" || keys[key] {
			return nil, nil, errBlazeConflict
		}
		keys[key] = true
	}
	return protocol, keys, nil
}

// The file overlay for pre-directory Cores edits a whole local document.
// Restrict these writes to host addresses inside the declared interfaces.
type peerPool struct {
	protocol  map[string]any
	networks  []netip.Prefix
	keys      map[string]bool
	addresses map[netip.Addr]bool
	routes    []netip.Prefix
}

func peerPoolFor(inbound any) (*peerPool, error) {
	p, keys, err := peerListener(inbound)
	if err != nil {
		return nil, err
	}
	peers := p["peers"].([]any)
	pool := &peerPool{protocol: p, keys: keys, addresses: map[netip.Addr]bool{}}
	interfaces, _ := p["addresses"].([]any)
	for _, value := range interfaces {
		prefix, err := netip.ParsePrefix(nativeString(value))
		if err != nil {
			return nil, errBlazeRejected
		}
		pool.networks = append(pool.networks, prefix.Masked())
		pool.addresses[prefix.Addr()] = true
	}
	for _, raw := range peers {
		peer := nativeMap(raw)
		routes, ok := peer["allowed_ips"].([]any)
		if !ok {
			return nil, errBlazeRejected
		}
		for _, raw := range routes {
			route, err := netip.ParsePrefix(nativeString(raw))
			if err != nil {
				return nil, errBlazeRejected
			}
			pool.routes = append(pool.routes, route)
		}
	}
	return pool, nil
}

func (pool *peerPool) permits(ip netip.Addr) bool {
	if pool.addresses[ip] || ip.IsMulticast() || ip.IsUnspecified() || ip.Is4In6() {
		return false
	}
	for _, r := range pool.routes {
		if r.Contains(ip) {
			return false
		}
	}
	for _, n := range pool.networks {
		if n.Contains(ip) && n.Addr() != ip && n.Contains(ip.Next()) {
			return true
		}
	}
	return false
}

func (pool *peerPool) add(peer blazePeer) error {
	if pool.keys[peer.Public] {
		return errBlazeRejected
	}
	pool.keys[peer.Public] = true
	for _, cidr := range peer.Addresses {
		prefix, err := netip.ParsePrefix(cidr)
		if err != nil || prefix.Bits() != prefix.Addr().BitLen() || !pool.permits(prefix.Addr()) {
			return errBlazeRejected
		}
		pool.addresses[prefix.Addr()] = true
	}
	return nil
}

func peerCandidate(base []byte, peers []blazePeer) ([]byte, error) {
	var doc map[string]any
	dec := json.NewDecoder(bytes.NewReader(base))
	dec.UseNumber()
	if dec.Decode(&doc) != nil || doc == nil {
		return nil, errBlazeRejected
	}
	inbounds := nativeMap(doc["inbounds"])
	pools := map[string]*peerPool{}
	for _, peer := range peers {
		pool := pools[peer.Inbound]
		if pool == nil {
			var err error
			pool, err = peerPoolFor(inbounds[peer.Inbound])
			if err != nil {
				return nil, err
			}
			pools[peer.Inbound] = pool
		}
		if peer.Site != nil {
			return nil, errBlazeUnsupported
		}
		if err := pool.add(peer); err != nil {
			return nil, err
		}
		pool.protocol["peers"] = append(pool.protocol["peers"].([]any), map[string]any{
			"public_key": peer.Public, "allowed_ips": peer.Addresses,
		})
	}
	return json.Marshal(doc)
}

func (w blazePeerSync) matches(j blazeProfileJournal, runtime blazeRuntimeSnapshot) bool {
	return j.DocumentV1 && j.Status == "applied" && j.Revision > 0 && w.Revision == strconv.Itoa(j.Revision) &&
		w.Epoch == j.Epoch && runtime.Epoch == w.Epoch && runtime.Generation != nil &&
		w.Generation == strconv.FormatUint(*runtime.Generation, 10) && *runtime.Generation == j.NativeGeneration
}
