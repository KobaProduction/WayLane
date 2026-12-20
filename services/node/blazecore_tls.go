package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

// BlazeCore watches server identity files even with --no-reload. Both readers
// select their own PEM blocks, so a single rename publishes the complete pair.
const blazeTLSRoot = "/etc/blazecore/"

var blazeTLSFile = regexp.MustCompile("^/etc/blazecore/wl-tls-[a-f0-9]{64}\\.pem$")

type blazeTLSChange struct {
	path          string
	before, after []byte
}

type blazeTLSPlan struct {
	document []byte
	preview  []byte
	staged   []string
	changes  []blazeTLSChange
}

func (p *blazeTLSPlan) discard() {
	for _, path := range p.staged {
		_ = os.Remove(path)
	}
}

// Only server identities can become file references. Never accept a path
// supplied by a panel as a destination for filesystem writes.
func blazeIdentities(doc map[string]any) map[string]map[string]any {
	slots := map[string]map[string]any{}
	for name, raw := range nativeMap(doc["inbounds"]) {
		listener := nativeMap(raw)
		protocol := nativeMap(listener["protocol"])
		add := func(kind, host string, value any) {
			if item := nativeMap(value); item != nil {
				slots[fmt.Sprintf("%q/%s/%q", name, kind, host)] = item
			}
		}
		add("quic", "", listener["quic_settings"])
		if protocol["type"] == "tls" {
			for _, kind := range []string{"tls_targets", "sni_targets"} {
				for host, target := range nativeMap(protocol[kind]) {
					add(kind, host, target)
				}
			}
			add("default", "", protocol["default_tls_target"])
		}
	}
	return slots
}

func blazeIdentityPath(target map[string]any) string {
	path := nativeString(target["cert"])
	if blazeTLSFile.MatchString(path) && target["key"] == path {
		return path
	}
	return ""
}

func (p *blazeTLSPlan) stage(dir, slot string, revision int, target map[string]any) error {
	cert, key := nativeString(target["cert"]), nativeString(target["key"])
	if strings.HasPrefix(cert, blazeTLSRoot) || strings.HasPrefix(key, blazeTLSRoot) {
		return errBlazeRejected
	}
	if !strings.HasPrefix(strings.TrimSpace(cert), "-----BEGIN CERTIFICATE-----") {
		return nil
	}
	if _, err := tls.X509KeyPair([]byte(cert), []byte(key)); err != nil {
		return errBlazeRejected
	}
	pem := []byte(strings.TrimSpace(cert) + "\n" + strings.TrimSpace(key) + "\n")
	name := fmt.Sprintf("wl-tls-%x.pem", sha256.Sum256([]byte(fmt.Sprintf("%d:%s:%s", revision, slot, pem))))
	path := filepath.Join(dir, name)
	if existing, err := readBlazePrivateFile(path, 192000); err == nil {
		if !bytes.Equal(existing, pem) {
			return errBlazeConflict
		}
	} else {
		if _, err := os.Lstat(path); !os.IsNotExist(err) || writeBlazePrivate(path, pem) != nil {
			return errBlazeRejected
		}
		p.staged = append(p.staged, path)
	}
	target["cert"], target["key"] = blazeTLSRoot+name, blazeTLSRoot+name
	return nil
}

func prepareBlazeTLS(dir string, revision int, previous, candidate []byte) (*blazeTLSPlan, error) {
	var old, next map[string]any
	if json.Unmarshal(candidate, &next) != nil {
		return nil, errBlazeRejected
	}
	_ = json.Unmarshal(previous, &old)
	targets := blazeIdentities(next)
	if len(targets) == 0 {
		return &blazeTLSPlan{document: candidate, preview: candidate}, nil
	}
	plan := &blazeTLSPlan{}
	for slot, target := range targets {
		if err := plan.stage(dir, slot, revision, target); err != nil {
			plan.discard()
			return nil, err
		}
	}
	plan.preview, _ = json.Marshal(next)
	plan.document = plan.preview
	if err := plan.compare(dir, blazeIdentities(old), targets); err != nil {
		plan.discard()
		return nil, err
	}
	same, _ := json.Marshal(next)
	if bytes.Equal(same, previous) {
		plan.document = previous
	} else {
		plan.changes = nil
	}
	return plan, nil
}

func (p *blazeTLSPlan) compare(dir string, old, next map[string]map[string]any) error {
	for slot, target := range next {
		current, proposed := blazeIdentityPath(old[slot]), blazeIdentityPath(target)
		if current == "" || proposed == "" {
			continue
		}
		path := filepath.Join(dir, filepath.Base(current))
		before, err := readBlazePrivateFile(path, 192000)
		if err != nil {
			return err
		}
		after, err := readBlazePrivateFile(filepath.Join(dir, filepath.Base(proposed)), 192000)
		if err != nil {
			return err
		}
		target["cert"], target["key"] = current, current
		if !bytes.Equal(before, after) {
			p.changes = append(p.changes, blazeTLSChange{path, before, after})
		}
	}
	return nil
}

func (p *blazeTLSPlan) publish() error {
	for i, change := range p.changes {
		if err := writeBlazePrivate(change.path, change.after); err != nil {
			for _, rollback := range p.changes[:i+1] {
				if writeBlazePrivate(rollback.path, rollback.before) != nil {
					return errBlazeConflict
				}
			}
			return err
		}
	}
	return nil
}

// Archive promotion uses a separate generation directory. Copy only validated
// private slots referenced by this exact approved profile before native check.
func copyBlazeIdentities(stage string, generation int, config []byte) error {
	var doc map[string]any
	if json.Unmarshal(config, &doc) != nil {
		return errBlazeRejected
	}
	source := filepath.Join(filepath.Dir(stage), fmt.Sprintf("g-%d", generation), "config")
	for _, slot := range blazeIdentities(doc) {
		if path := blazeIdentityPath(slot); path != "" {
			name := filepath.Base(path)
			pem, err := readBlazePrivateFile(filepath.Join(source, name), 192000)
			if err != nil || writeBlazePrivate(filepath.Join(stage, "config", name), pem) != nil {
				return errBlazeRejected
			}
		}
	}
	return nil
}

func (p *blazeTLSPlan) applyPatch(
	ctx context.Context, engine blazeProfileEngine, state blazeState, m blazeManagement, base string,
	current blazeRuntimeSnapshot, journal blazeProfileJournal, profile blazeDocumentProfile, check bool,
) map[string]any {
	staged := filepath.Join(base, "config", "candidate.json")
	if writeBlazePrivate(staged, p.preview) != nil {
		return blazeProfileFailure(profile.Revision, "profile_unavailable")
	}
	defer os.Remove(staged)
	if engine.CheckProfile(ctx, state.AppliedGeneration, state.Image) != nil {
		return blazeProfileFailure(profile.Revision, "profile_preflight")
	}
	if check {
		return map[string]any{"epoch": current.Epoch, "native_generation": strconv.FormatUint(*current.Generation, 10),
			"mode": "patch", "disruptive": false, "sections": []any{"certificates"}, "objects": []any{}}
	}
	confirmed, err := m.Runtime(ctx)
	if profile.ExpectedMode != "patch" || err != nil || confirmed.Epoch != current.Epoch || *confirmed.Generation != *current.Generation {
		return blazeProfileFailure(profile.Revision, "stale_profile")
	}
	if p.publish() != nil {
		return blazeProfileFailure(profile.Revision, "profile_uncertain")
	}
	journal.Revision = profile.Revision
	if saveBlazeProfileJournal(base, journal) != nil {
		return blazeProfileFailure(profile.Revision, "profile_uncertain")
	}
	return blazeProfileSuccess(profile.Revision, current)
}
