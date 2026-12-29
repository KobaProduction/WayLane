package main

// Leases are derived by Panel from committed entitlement. Node translates a
// complete, short-lived UUID-first desired set to the private Core CAS API.
// Never persist protocol credentials or extend a received absolute expiry.
import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"regexp"
	"strconv"
	"time"
)

const blazeAccessCapability = "blazecore.access.v1"
const blazeAccessKind = "blazecore_access"
const blazeSyncKind = "blazecore_sync"
const maxBlazeGrants = 1024
const maxBlazeLeaseSeconds = 120

var blazePassword = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)

type blazeAccessEngine interface {
	Management(context.Context, int, string) (blazeManagement, error)
}

type blazeWireGrant struct {
	SubscriptionUUID string            `json:"subscription_uuid"`
	CredentialUUID   string            `json:"credential_uuid"`
	ExpiresAt        string            `json:"expires_at"`
	Credentials      []blazeCredential `json:"credentials,omitempty"`
}

type blazeWireSync struct {
	Inbound          string           `json:"inbound,omitempty"`
	NativeGeneration string           `json:"runtime_generation,omitempty"`
	Epoch            string           `json:"epoch"`
	Revision         string           `json:"revision"`
	Grants           []blazeWireGrant `json:"grants"`
	ProfileRevision  string           `json:"profile_revision,omitempty"`
	SyncID           string           `json:"sync_id,omitempty"`
}

type blazeSyncReceipt struct {
	ID, Epoch  string
	Revision   uint64
	Generation uint64
}

func blazeParseUint(raw string) (uint64, error) {
	n, err := strconv.ParseUint(raw, 10, 64)
	if err != nil || strconv.FormatUint(n, 10) != raw {
		return 0, errors.New("invalid BlazeCore decimal integer")
	}
	return n, nil
}

func decodeBlazeSync(message *controlEnvelope, now time.Time) (blazeAccessSnapshot, []blazeGrant, error) {
	var prior blazeAccessSnapshot
	if message == nil || message.CoreID != blazeCoreID || message.Kind != blazeSyncKind ||
		message.Operation != "replace" || message.Generation == 0 || message.Generation > blazeMaxGeneration || message.Payload == nil {
		return prior, nil, errors.New("invalid BlazeCore access envelope")
	}
	raw, err := json.Marshal(message.Payload.AsMap())
	if err != nil || len(raw) > 512000 {
		return prior, nil, errors.New("invalid BlazeCore access payload")
	}
	var wire blazeWireSync
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err = decoder.Decode(&wire); err != nil || !blazeUUID.MatchString(wire.Epoch) || wire.Grants == nil || len(wire.Grants) > maxBlazeGrants {
		return prior, nil, errors.New("invalid BlazeCore lease set")
	}
	var trailing any
	if err = decoder.Decode(&trailing); err != io.EOF {
		return prior, nil, errors.New("invalid BlazeCore lease set")
	}
	revision, err := blazeParseUint(wire.Revision)
	if err != nil || revision == ^uint64(0) {
		return prior, nil, errors.New("invalid BlazeCore access revision")
	}
	if wire.ProfileRevision != "" {
		n, e := blazeParseUint(wire.ProfileRevision)
		if e != nil || n == 0 || n > blazeMaxGeneration || !blazeUUID.MatchString(wire.SyncID) {
			return prior, nil, errors.New("invalid BlazeCore profile revision")
		}
	}
	if wire.ProfileRevision == "" && wire.SyncID != "" {
		return prior, nil, errors.New("unexpected profile sync identity")
	}
	if wire.Inbound != "" || wire.NativeGeneration != "" {
		generation, e := blazeParseUint(wire.NativeGeneration)
		if e != nil || generation == 0 || !validScope(wire.Inbound) || wire.ProfileRevision == "" {
			return prior, nil, errors.New("invalid BlazeCore inbound scope")
		}
		prior.Tag, prior.Generation = wire.Inbound, generation
	}
	prior.Epoch = wire.Epoch
	prior.Revision = revision
	seenSubjects := map[string]bool{}
	seenKeys := map[string]bool{}
	extraKeys := map[string]bool{}
	vmessCount := 0
	grants := make([]blazeGrant, 0, len(wire.Grants))
	nowUnix := uint64(now.Unix())
	for _, g := range wire.Grants {
		expiry, e := blazeParseUint(g.ExpiresAt)
		if e != nil || expiry <= nowUnix || expiry > nowUnix+maxBlazeLeaseSeconds ||
			!blazeUUID.MatchString(g.SubscriptionUUID) || !blazeUUID.MatchString(g.CredentialUUID) ||
			g.SubscriptionUUID == g.CredentialUUID || seenSubjects[g.SubscriptionUUID] || seenKeys[g.CredentialUUID] {
			return prior, nil, errors.New("invalid or duplicate BlazeCore grant")
		}
		seenSubjects[g.SubscriptionUUID] = true
		seenKeys[g.CredentialUUID] = true
		credentials := []blazeCredential{{Protocol: "vless", UUID: g.CredentialUUID}}
		if (wire.Inbound != "" && len(g.Credentials) != 0) || len(g.Credentials) > 2 || (len(g.Credentials) > 0 && wire.ProfileRevision == "") {
			return prior, nil, errors.New("unnegotiated BlazeCore protocol credentials")
		}
		protocols := map[string]bool{}
		for _, c := range g.Credentials {
			if protocols[c.Protocol] || c.Username != "" {
				return prior, nil, errors.New("duplicate or invalid BlazeCore protocol credential")
			}
			protocols[c.Protocol] = true
			var key string
			switch c.Protocol {
			case "vmess":
				if !blazeUUID.MatchString(c.UUID) || c.UUID == g.SubscriptionUUID || c.Password != "" || vmessCount >= 256 {
					return prior, nil, errors.New("invalid managed VMess credential")
				}
				vmessCount++
				key = "vmess/" + c.UUID
			case "trojan":
				if c.UUID != "" || !blazePassword.MatchString(c.Password) || c.Password == g.SubscriptionUUID {
					return prior, nil, errors.New("invalid managed Trojan credential")
				}
				key = "trojan/" + c.Password
			default:
				return prior, nil, errors.New("unsupported managed protocol")
			}
			if extraKeys[key] {
				return prior, nil, errors.New("duplicate managed credential")
			}
			extraKeys[key] = true
			credentials = append(credentials, c)
		}
		grants = append(grants, blazeGrant{Subject: g.SubscriptionUUID, Credentials: credentials, ExpiresAt: expiry})
	}
	return prior, grants, nil
}

func (r *blazeChildRuntime) Management(ctx context.Context, generation int, image string) (blazeManagement, error) {
	var empty blazeManagement
	child, err := r.ownedChild(ctx)
	if err != nil || child == nil || !child.running || child.generation != generation ||
		!blazeManagedImage(image) || child.image != image {
		return empty, errors.New("matching managed BlazeCore child unavailable")
	}
	base, err := r.generationDir(generation)
	if err != nil {
		return empty, err
	}
	return blazeManagementForGeneration(base)
}

// Caller holds the driver lock. Lifecycle changes and admission cannot race.
func (d *blazeCoreDriver) accessTarget(ctx context.Context) (blazeState, blazeManagement, error) {
	var empty blazeManagement
	if d.fencedArchiveLifecycle() {
		return blazeState{}, empty, errors.New("BlazeCore replacement recovery required")
	}
	state, err := readBlazeState(d.stateDir)
	if err != nil || state.Status != "running" || state.ResultStatus != "running" ||
		state.AppliedGeneration != state.LastGeneration || !blazeManagedImage(state.Image) {
		return state, empty, errors.New("confirmed managed BlazeCore generation unavailable")
	}
	engine, ok := d.engine.(blazeAccessEngine)
	if !ok {
		return state, empty, errors.New("BlazeCore access engine unavailable")
	}
	m, err := engine.Management(ctx, state.AppliedGeneration, state.Image)
	return state, m, err
}

func (d *blazeCoreDriver) ReconcileAccess(ctx context.Context, message *controlEnvelope) error {
	prior, grants, err := decodeBlazeSync(message, time.Now())
	if err != nil {
		return err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	state, m, err := d.accessTarget(ctx)
	if err != nil || uint64(state.AppliedGeneration) != message.Generation {
		return errors.New("stale BlazeCore lifecycle generation")
	}
	// A downgraded Panel cannot renew grants on an already-public
	// profile. Empty replacement is always permitted for revocation.
	if len(grants) > 0 || prior.Tag != "" {
		base := filepath.Join(d.stateDir, "blazecore", fmt.Sprintf("g-%d", state.AppliedGeneration))
		j, e := readBlazeProfileJournal(base)
		if e != nil {
			return errors.New("BlazeCore profile state unavailable")
		}
		var profileRevision string
		if field := message.Payload.GetFields()["profile_revision"]; field != nil {
			profileRevision = field.GetStringValue()
		}
		if j.Revision > 0 {
			if j.Status != "applied" || profileRevision != strconv.Itoa(j.Revision) {
				return errors.New("BlazeCore profile revision is not confirmed")
			}
			runtime, e := m.Runtime(ctx)
			if e != nil || runtime.Epoch != j.Epoch || *runtime.Generation != j.NativeGeneration {
				return errors.New("BlazeCore profile epoch changed")
			}
			allowed := map[string]bool{"vless": true}
			for _, p := range j.Protocols {
				allowed[p] = true
			}
			for _, grant := range grants {
				for _, c := range grant.Credentials {
					if !allowed[c.Protocol] {
						return errors.New("BlazeCore credential targets inactive protocol")
					}
				}
			}
		} else if profileRevision != "" {
			return errors.New("BlazeCore profile not applied")
		}
	}
	if prior.Tag == "" && len(grants) > 0 {
		if _, tagged, err := d.scopeNames(state); err != nil || tagged {
			return errBlazeUnsupported
		}
	}
	if prior.Tag != "" {
		return d.replaceScoped(ctx, state, m, prior, grants, message)
	}
	current, err := m.Access(ctx)
	if err != nil {
		return err
	}
	if current.Epoch != prior.Epoch || current.Revision != prior.Revision {
		return errBlazeConflict
	}
	// Core validates the same epoch/revision again atomically. Never turn a
	// stale or ambiguous response into a new mutation without a Panel decision.
	receipt, err := m.Replace(ctx, prior, grants)
	if err == nil {
		id := message.Payload.GetFields()["sync_id"].GetStringValue()
		d.accessReceipt = blazeSyncReceipt{ID: id, Epoch: receipt.Epoch, Revision: receipt.Revision, Generation: message.Generation}
	}
	return err
}

func (d *blazeCoreDriver) ReadAccess(ctx context.Context) (uint64, map[string]any, error) {
	if !d.mu.TryLock() {
		return 0, nil, nil
	}
	defer d.mu.Unlock()
	state, m, err := d.accessTarget(ctx)
	if err != nil {
		return 0, nil, err
	}
	runtime, err := m.Runtime(ctx)
	if err != nil {
		return 0, nil, err
	}
	snapshot, err := m.Access(ctx)
	if err != nil {
		return 0, nil, err
	}
	if snapshot.Epoch != runtime.Epoch {
		return 0, nil, errors.New("BlazeCore epoch changed")
	}
	subjects := make([]any, 0, len(snapshot.Subjects))
	for _, subject := range snapshot.Subjects {
		var expiry any
		if subject.ExpiresAt != nil {
			expiry = strconv.FormatUint(*subject.ExpiresAt, 10)
		}
		subjects = append(subjects, map[string]any{
			"subscription_uuid": subject.Subject, "expires_at": expiry,
			"active_sessions": float64(subject.ActiveSessions),
			"uplink":          subject.Upload, "downlink": subject.Download,
		})
	}
	payload := map[string]any{
		"epoch": snapshot.Epoch, "revision": strconv.FormatUint(snapshot.Revision, 10),
		"runtime_generation": strconv.FormatUint(*runtime.Generation, 10), "subjects": subjects,
	}
	if r := d.accessReceipt; r.ID != "" && r.Epoch == snapshot.Epoch && r.Revision == snapshot.Revision && r.Generation == uint64(state.AppliedGeneration) {
		payload["applied_sync_id"] = r.ID
	}
	d.reportPeerSync(state, runtime, payload)
	supported, supportErr := m.supportsPeerTraffic(ctx)
	payload["peer_traffic_ready"] = supportErr == nil && supported
	if d.peers != nil && payload["peer_sync_id"] != nil {
		labels := append(d.peers.peers[:len(d.peers.peers):len(d.peers.peers)], d.peers.retired...)
		if rows, readErr := m.peerUsage(ctx, runtime, labels); readErr != nil {
			payload["peer_usage_gap"] = true
		} else if rows != nil {
			payload["peer_usage"] = rows
		}
	}
	if err = d.reportScopes(ctx, state, m, runtime, payload); err != nil {
		return 0, nil, err
	}
	return uint64(state.AppliedGeneration), payload, nil
}
