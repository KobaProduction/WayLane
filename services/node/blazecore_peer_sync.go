package main

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"os"
	"path/filepath"
)

type peerKeys map[string]bool

// Only public keys are journaled, scoped to the process and opaque server.
// A restart must be able to withdraw an unacknowledged, partially applied batch.
type peerOwners struct {
	Epoch string
	Keys  map[string]peerKeys
}

func readPeerOwners(base, epoch string) (peerOwners, error) {
	empty := peerOwners{epoch, map[string]peerKeys{}}
	path := filepath.Join(base, "peer-owners.json")
	if _, err := os.Lstat(path); errors.Is(err, os.ErrNotExist) {
		return empty, nil
	}
	raw, err := readBlazePrivateFile(path, 4<<20)
	if err != nil {
		return empty, err
	}
	var saved peerOwners
	if json.Unmarshal(raw, &saved) != nil || saved.Keys == nil || !blazeUUID.MatchString(saved.Epoch) {
		return empty, errBlazeConflict
	}
	if saved.Epoch != epoch {
		return empty, nil
	}
	return saved, nil
}

func (owners peerOwners) save(base string) error {
	raw, err := json.Marshal(owners)
	if err != nil || len(raw) > 4<<20 {
		return errBlazeRejected
	}
	return writeBlazePrivate(filepath.Join(base, "peer-owners.json"), raw)
}

type peerTarget struct {
	id      string
	traffic string
	static  peerKeys
	owned   peerKeys
	want    map[string]peerEntry
}

func peerTargets(raw []byte, servers []peerServer, owners peerOwners, peers []blazePeer) ([]peerTarget, error) {
	var doc struct {
		Inbounds map[string]any `json:"inbounds"`
	}
	if json.Unmarshal(raw, &doc) != nil || doc.Inbounds == nil {
		return nil, errBlazeRejected
	}
	requested := make(map[string][]blazePeer)
	for _, p := range peers {
		requested[p.Inbound] = append(requested[p.Inbound], p)
	}
	count := make(map[string]int)
	for _, server := range servers {
		count[server.Tag]++
	}
	var targets []peerTarget
	for _, server := range servers {
		owned, pending := owners.Keys[server.ID], requested[server.Tag]
		if len(owned)+len(pending) == 0 {
			continue
		}
		if count[server.Tag] != 1 || server.Tag == "" ||
			(server.Protocol != "wireguard" && server.Protocol != "amneziawg") {
			return nil, errBlazeConflict
		}
		protocol, static, err := peerListener(doc.Inbounds[server.Tag])
		if err != nil {
			return nil, err
		}
		if !server.matchesTraffic(nativeString(protocol["traffic"])) {
			return nil, errBlazeConflict
		}
		target := peerTarget{id: server.ID, traffic: server.Traffic, static: static, owned: owned, want: map[string]peerEntry{}}
		for _, peer := range pending {
			if _, duplicate := target.want[peer.Public]; duplicate || static[peer.Public] {
				return nil, errBlazeConflict
			}
			if peer.Site != nil && len(peer.Addresses) > 1 && server.Traffic != "raw_ip" {
				return nil, errBlazeRejected
			}
			entry := peerEntry{peerLabels: peer.peerLabels, Public: peer.Public, Addresses: peer.Addresses}
			if peer.Site != nil {
				entry.Endpoint, entry.Keepalive = peer.Site.Endpoint, peer.Site.Keepalive
			}
			target.want[peer.Public] = entry
		}
		targets = append(targets, target)
		delete(requested, server.Tag)
	}
	if len(requested) != 0 {
		return nil, errBlazeConflict
	}
	return targets, nil
}

func (t peerTarget) keys() peerKeys {
	keys := make(peerKeys, len(t.want))
	for key := range t.want {
		keys[key] = true
	}
	return keys
}

func (m blazeManagement) applyPeerTarget(ctx context.Context, rt blazeRuntimeSnapshot, base string, owners peerOwners, t peerTarget) error {
	snapshot, err := m.peerState(ctx, rt, t.id, nil)
	if err != nil {
		return err
	}
	change, err := t.diff(snapshot)
	if err != nil || change.empty() {
		return err
	}
	reserved := t.keys()
	maps.Copy(reserved, t.owned)
	owners.Keys[t.id] = reserved
	if err := owners.save(base); err != nil {
		return err
	}
	result, err := m.peerState(ctx, rt, t.id, &change)
	if errors.Is(err, errPeerWriteConflict) {
		// A rejected revision cannot establish ownership of a concurrent writer's keys.
		owners.Keys[t.id] = t.owned
		return errors.Join(err, owners.save(base))
	}
	if err != nil {
		// A lost receipt may already have committed. Never replay a stale
		// revision. An unresolved difference is retried from a fresh list.
		result, err = m.peerState(ctx, rt, t.id, nil)
		if err != nil {
			return err
		}
	}
	t.owned = reserved
	remaining, err := t.diff(result)
	if err != nil || !remaining.empty() {
		return errBlazeConflict
	}
	return nil
}

func (d *blazeCoreDriver) syncHotPeers(ctx context.Context, base string, m blazeManagement, rt blazeRuntimeSnapshot, j blazeProfileJournal, peers []blazePeer, caps peerCapabilities) error {
	raw, err := readReplacementConfig(base)
	expected := j.peerBaseline()
	if *rt.Generation != j.NativeGeneration {
		if len(peers) != 0 || j.PeerBaseHash == "" || *rt.Generation != j.NativeGeneration+1 {
			return errBlazeConflict
		}
		expected = j.Hash
		if err == nil && hashBlazeReplacementBytes(raw) != expected {
			raw, err = readBlazePrivateFile(filepath.Join(base, "config", "candidate.json"), 192000)
		}
	}
	if err != nil || hashBlazeReplacementBytes(raw) != expected {
		return errBlazeConflict
	}
	owners, err := readPeerOwners(base, rt.Epoch)
	if err != nil {
		return err
	}
	servers, err := m.peerDirectory(ctx, rt)
	if err != nil {
		return err
	}
	targets, err := peerTargets(raw, servers, owners, peers)
	if err != nil {
		return err
	}
	for _, target := range targets {
		if target.traffic == "raw_ip" && len(target.want) != 0 && (caps.RawIP != 1 || caps.Traffic != 1) {
			return errBlazeUnsupported
		}
	}
	j.PeerPending, j.PeerHot = true, true
	if err := saveBlazeProfileJournal(base, j); err != nil {
		return err
	}
	d.peers.beginRecovery(peers)
	var failed error
	confirmed := peerOwners{rt.Epoch, map[string]peerKeys{}}
	for _, target := range targets {
		if err := m.applyPeerTarget(ctx, rt, base, owners, target); err != nil {
			failed = errors.Join(failed, err)
			continue
		}
		if len(target.want) > 0 {
			confirmed.Keys[target.id] = target.keys()
		}
	}
	if failed != nil {
		return failed
	}
	return confirmed.save(base)
}
