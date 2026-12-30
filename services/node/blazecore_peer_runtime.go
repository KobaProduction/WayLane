package main

import (
	"context"
	"crypto/rand"
	"fmt"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Leases survive a control-stream reconnect in memory, never a Core restart.
type livePeerSet struct {
	generation int
	epoch      string
	runtime    uint64
	peers      []blazePeer
	retired    []blazePeer
	syncID     string
	recovering bool
}

// A failed multi-server sync may already have revoked or rotated a key.
// Recovery must never replay it or extend an unconfirmed lease.
func (s *livePeerSet) beginRecovery(next []blazePeer) {
	if s == nil {
		return
	}
	type identity struct{ tag, key string }
	requested := make(map[identity]blazePeer, len(next))
	for _, p := range next {
		requested[identity{p.Inbound, p.Public}] = p
	}
	var keep []blazePeer
	for _, old := range s.peers {
		if p, ok := requested[identity{old.Inbound, old.Public}]; ok && samePeer(old, p) {
			old.Expires = min(old.Expires, p.Expires)
			keep = append(keep, old)
		}
	}
	s.peers, s.recovering = keep, true
}

func (s *livePeerSet) current(generation int, j blazeProfileJournal) bool {
	return s != nil && !j.PeerPending && s.generation == generation && s.epoch == j.Epoch && s.runtime == j.NativeGeneration
}

func samePeer(a, b blazePeer) bool {
	return (a.Site == b.Site || (a.Site != nil && b.Site != nil && *a.Site == *b.Site)) && a.peerLabels == b.peerLabels && a.Public == b.Public && a.Inbound == b.Inbound && slices.Equal(a.Addresses, b.Addresses)
}

// A failed profile PUT leaves the old live peers in the Core. Preserve the
// validated static baseline until a replacement is positively confirmed.
func pendingDocument(old blazeProfileJournal, revision int, hash string, rt blazeRuntimeSnapshot) blazeProfileJournal {
	j := blazeProfileJournal{Revision: revision, Hash: hash, Status: "pending", Epoch: rt.Epoch,
		NativeGeneration: *rt.Generation, NativeConfig: true, DocumentV1: true}
	if old.PeerActive && old.Epoch == rt.Epoch && old.NativeGeneration == *rt.Generation {
		j.PeerActive, j.PeerHot = true, old.PeerHot
		j.PeerBaseHash = old.peerBaseline()
	}
	return j
}

func (j blazeProfileJournal) peerBaseline() string {
	if j.PeerBaseHash != "" {
		return j.PeerBaseHash
	}
	return j.Hash
}

func (d *blazeCoreDriver) peerBase(generation int) string {
	return filepath.Join(d.stateDir, "blazecore", fmt.Sprintf("g-%d", generation))
}

func (d *blazeCoreDriver) reportPeerSync(state blazeState, rt blazeRuntimeSnapshot, payload map[string]any) {
	base := d.peerBase(state.AppliedGeneration)
	j, err := readBlazeProfileJournal(base)
	if err != nil || j.Status != "applied" || !j.DocumentV1 {
		return
	}
	if j.Epoch != rt.Epoch {
		if *rt.Generation != 1 || recoverPeerEpoch(base, j, rt) != nil {
			return
		}
		d.peers = nil
		j, err = readBlazeProfileJournal(base)
	}
	if err != nil || j.PeerPending || j.NativeGeneration != *rt.Generation || j.Epoch != rt.Epoch {
		return
	}
	if *rt.Generation == 1 {
		raw, err := readReplacementConfig(base)
		if err != nil || hashBlazeReplacementBytes(raw) != j.Hash {
			return
		}
		payload["peer_document_revision"] = strconv.Itoa(j.Revision)
	}
	if j.PeerSyncID == "" {
		return
	}
	if j.PeerActive && !d.peers.current(state.AppliedGeneration, j) {
		return
	}
	payload["peer_sync_id"] = j.PeerSyncID
	payload["peer_profile_revision"] = strconv.Itoa(j.Revision)
}

func (d *blazeCoreDriver) reconcilePeers(ctx context.Context, generation uint64, wire *blazePeerSync) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	state, m, err := d.accessTarget(ctx)
	if err != nil || uint64(state.AppliedGeneration) != generation {
		return errBlazeConflict
	}
	base := d.peerBase(state.AppliedGeneration)
	j, err := readBlazeProfileJournal(base)
	if err != nil || j.PeerPending {
		return errBlazeConflict
	}
	rt, err := m.Runtime(ctx)
	if err != nil || !wire.matches(j, rt) {
		return errBlazeConflict
	}
	if err := m.checkPeerAccounting(ctx, wire.Peers); err != nil {
		return err
	}
	return d.installPeers(ctx, state, m, rt, j, wire.Peers, wire.ID)
}

func (d *blazeCoreDriver) installPeers(ctx context.Context, state blazeState, m blazeManagement, rt blazeRuntimeSnapshot, j blazeProfileJournal, peers []blazePeer, id string) error {
	base := d.peerBase(state.AppliedGeneration)
	// Renewals update only the deadline and acknowledgement, never the running sockets.
	var retired []blazePeer
	unchanged := !j.PeerActive && !j.PeerPending && len(peers) == 0
	if d.peers.current(state.AppliedGeneration, j) {
		unchanged = slices.EqualFunc(d.peers.peers, peers, samePeer)
		if id != "" {
			previous := append(slices.Clone(d.peers.retired), d.peers.peers...)
			retired = retiredTrafficLabels(previous, peers, time.Now().Unix())
		}
	}
	if !unchanged {
		caps, err := m.peerCapabilities(ctx)
		if err != nil {
			return err
		}
		if caps.Peers != nil {
			if *caps.Peers != 1 {
				return errBlazeUnsupported
			}
			j.PeerHot = true
			if err := d.syncHotPeers(ctx, base, m, rt, j, peers, caps); err != nil {
				return err
			}
		} else {
			// Only older releases lack the directory. Never replace a live
			// document because a current server is still starting.
			minor, err := strconv.Atoi(strings.TrimPrefix(state.Version, "0."))
			if j.PeerHot || err != nil || !strings.HasPrefix(state.Version, "0.") || minor >= 40 {
				return errBlazeUnsupported
			}
			generation, err := d.replacePeerOverlay(ctx, base, m, rt, j, peers)
			if err != nil {
				return err
			}
			j.NativeGeneration = generation
		}
	}
	j.PeerActive, j.PeerSyncID, j.PeerPending = len(peers) > 0, id, false
	if err := saveBlazeProfileJournal(base, j); err != nil {
		return err
	}
	d.peers = &livePeerSet{generation: state.AppliedGeneration, epoch: j.Epoch, runtime: j.NativeGeneration, peers: peers, retired: retired, syncID: id}
	return nil
}

func (d *blazeCoreDriver) replacePeerOverlay(ctx context.Context, base string, m blazeManagement, rt blazeRuntimeSnapshot, j blazeProfileJournal, peers []blazePeer) (uint64, error) {
	raw, err := readReplacementConfig(base)
	if err != nil || hashBlazeReplacementBytes(raw) != j.peerBaseline() {
		return 0, errBlazeConflict
	}
	candidate, err := peerCandidate(raw, peers)
	if err != nil {
		return 0, err
	}
	request, err := m.prepareSwap(ctx, rt, candidate)
	if err != nil {
		return 0, err
	}
	if request == nil {
		return 0, errBlazeUnsupported
	}
	// An ambiguous PUT (including a Node crash before the receipt) must be
	// reconciled to the static baseline before accepting any new grants.
	// A recovery PUT can itself lose its receipt. Record the observed
	// generation for each attempt, so the next retry still has a +1 window.
	j.NativeGeneration = *rt.Generation
	j.PeerPending = true
	if err = saveBlazeProfileJournal(base, j); err != nil {
		return 0, err
	}
	d.peers = nil
	applied, err := m.swap(ctx, request)
	if err != nil {
		return 0, err
	}
	observed, err := m.Runtime(ctx)
	if err != nil || observed.Epoch != rt.Epoch || *observed.Generation != applied {
		return 0, errBlazeConflict
	}
	return applied, nil
}

func recoverPeerEpoch(base string, j blazeProfileJournal, rt blazeRuntimeSnapshot) error {
	raw, err := readReplacementConfig(base)
	if err != nil || hashBlazeReplacementBytes(raw) != j.peerBaseline() {
		return errBlazeConflict
	}
	j.PeerActive, j.PeerPending, j.PeerHot, j.PeerSyncID = false, false, false, ""
	j.Epoch, j.NativeGeneration = rt.Epoch, *rt.Generation
	j.PeerBaseHash, j.ConfirmedGeneration = "", 0
	return saveBlazeProfileJournal(base, j)
}

func (d *blazeCoreDriver) watchPeerLeases(ctx context.Context) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	recoverPending := true
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			if d.mu.TryLock() {
				recoverPending = d.expirePeers(ctx, now, recoverPending)
				d.mu.Unlock()
			}
		}
	}
}

// Expiry is independent of panel availability. After process loss the grant
// set is unknown, so remove that overlay and await a fresh authorized snapshot.
func (d *blazeCoreDriver) expirePeers(ctx context.Context, now time.Time, recoverPending bool) bool {
	if !recoverPending && d.peers != nil && !d.peers.recovering && !slices.ContainsFunc(d.peers.peers, func(p blazePeer) bool { return p.Expires <= now.Unix() }) {
		return false
	}
	state, err := readBlazeState(d.stateDir)
	if err != nil {
		return true
	}
	if state.Status == "stopped" || state.AppliedGeneration == 0 {
		d.peers = &livePeerSet{}
		return false
	}
	j, err := readBlazeProfileJournal(d.peerBase(state.AppliedGeneration))
	if err != nil {
		return true
	}
	if !j.PeerActive && !j.PeerPending {
		if d.peers != nil && len(d.peers.retired) > 0 && d.peers.current(state.AppliedGeneration, j) {
			return false
		}
		d.peers = &livePeerSet{}
		return false
	}
	work, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	// An unsuccessful Stop may leave a live, owned child in unknown state.
	// Cleanup is allowed against that exact child, never new admission.
	engine, ok := d.engine.(blazeAccessEngine)
	if !ok || !j.DocumentV1 || (j.Status != "applied" && j.PeerBaseHash == "") {
		return true
	}
	m, err := engine.Management(work, state.AppliedGeneration, state.Image)
	if err != nil {
		return true
	}
	rt, err := m.Runtime(work)
	if err != nil {
		return true
	}
	if rt.Epoch != j.Epoch {
		// The owned child started from disk. Never acknowledge an overlay
		// from its predecessor, or promote an unconfirmed profile.
		if err := recoverPeerEpoch(d.peerBase(state.AppliedGeneration), j, rt); err != nil {
			return true
		}
		d.peers = &livePeerSet{}
		return false
	}
	if j.PeerHot && j.PeerBaseHash != "" && *rt.Generation == j.NativeGeneration+1 {
		// A route-only swap can keep live peers even if its receipt was lost.
		// Withdraw them without promoting the unconfirmed document.
		d.peers = nil
		return d.installPeers(work, state, m, rt, j, nil, "") != nil
	}
	if !j.PeerHot && j.ConfirmedGeneration != 0 && j.PeerBaseHash != "" && *rt.Generation == j.ConfirmedGeneration {
		d.peers = &livePeerSet{}
		return false
	}
	if *rt.Generation != j.NativeGeneration && !(j.PeerPending && !j.PeerHot && *rt.Generation == j.NativeGeneration+1) {
		return true
	}
	var keep []blazePeer
	if d.peers.current(state.AppliedGeneration, j) || (j.PeerHot && j.PeerPending && d.peers != nil &&
		d.peers.epoch == j.Epoch && d.peers.generation == state.AppliedGeneration) {
		for _, peer := range d.peers.peers {
			if peer.Expires > now.Unix() {
				keep = append(keep, peer)
			}
		}
	}
	raw := make([]byte, 16)
	if _, err := rand.Read(raw); err != nil {
		return true
	}
	return d.installPeers(work, state, m, rt, j, keep, uuidV4(raw)) != nil
}
