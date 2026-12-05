package main

// Leases are derived by Panel from committed entitlement. Node translates a
// complete, short-lived UUID-first desired set to the private Core CAS API.
// Never persist protocol credentials or extend a received absolute expiry.
import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"strconv"
	"time"
)

const blazeAccessCapability = "blazecore.access.v1"
const blazeAccessKind = "blazecore_access"
const blazeSyncKind = "blazecore_sync"
const maxBlazeGrants = 1024
const maxBlazeLeaseSeconds = 120

type blazeAccessEngine interface {
	Management(context.Context, int, string) (blazeManagement, error)
}

type blazeWireGrant struct {
	SubscriptionUUID string `json:"subscription_uuid"`
	CredentialUUID   string `json:"credential_uuid"`
	ExpiresAt        string `json:"expires_at"`
}

type blazeWireSync struct {
	Epoch    string           `json:"epoch"`
	Revision string           `json:"revision"`
	Grants   []blazeWireGrant `json:"grants"`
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
	prior.Epoch = wire.Epoch
	prior.Revision = revision
	seenSubjects := map[string]bool{}
	seenKeys := map[string]bool{}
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
		grants = append(grants, blazeGrant{Subject: g.SubscriptionUUID, Credentials: []blazeCredential{
			{Protocol: "vless", UUID: g.CredentialUUID},
		}, ExpiresAt: expiry})
	}
	return prior, grants, nil
}

func (r *blazeChildRuntime) Management(ctx context.Context, generation int, image string) (blazeManagement, error) {
	var empty blazeManagement
	child, err := r.ownedChild(ctx)
	if err != nil || child == nil || !child.running || child.generation != generation ||
		image != blazeStableImage || child.image != image {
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
	state, err := readBlazeState(d.stateDir)
	var empty blazeManagement
	if err != nil || state.Status != "running" || state.ResultStatus != "running" ||
		state.AppliedGeneration != state.LastGeneration || state.Image != blazeStableImage {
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
	current, err := m.Access(ctx)
	if err != nil {
		return err
	}
	if current.Epoch != prior.Epoch || current.Revision != prior.Revision {
		return errBlazeConflict
	}
	// Core validates the same epoch/revision again atomically. Never turn a
	// stale or ambiguous response into a new mutation without a Panel decision.
	_, err = m.Replace(ctx, prior, grants)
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
	return uint64(state.AppliedGeneration), map[string]any{
		"epoch": snapshot.Epoch, "revision": strconv.FormatUint(snapshot.Revision, 10),
		"runtime_generation": strconv.FormatUint(*runtime.Generation, 10), "subjects": subjects,
	}, nil
}
