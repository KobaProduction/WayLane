package main

// Profile revisions are separate from the container lifecycle generation.
// Only native managed TLS endpoints are allowed. The local management bearer
// never travels on WSS; certificate material is staged in the private volume.
import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const blazeProfileCapability = "blazecore.profile.v1"
const blazeProfileKind = "blazecore_config"
const blazeProfileResultKind = "blazecore_config_result"

type blazeProfile struct {
	Revision      int              `json:"revision"`
	Host          *string          `json:"host"`
	Ports         map[string]int   `json:"ports"`
	Certificate   string           `json:"certificate,omitempty"`
	PrivateKey    string           `json:"private_key,omitempty"`
	NativeEntries []map[string]any `json:"native_entries"`
}

type blazeProfileJournal struct {
	Revision         int      `json:"revision"`
	Hash             string   `json:"hash"`
	Status           string   `json:"status"`
	ErrorCode        string   `json:"error_code,omitempty"`
	Epoch            string   `json:"epoch,omitempty"`
	NativeGeneration uint64   `json:"native_generation,omitempty"`
	Protocols        []string `json:"protocols,omitempty"`
	NativeConfig     bool     `json:"native_config,omitempty"`
}

type blazeProfileEngine interface {
	CheckProfile(context.Context, int, string) error
}

var blazeHostLabel = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$`)

func blazeDNSName(host string) bool {
	parts := strings.Split(host, ".")
	if len(host) > 253 || len(parts) < 2 {
		return false
	}
	if _, err := strconv.Atoi(parts[len(parts)-1]); err == nil {
		return false
	}
	for _, part := range parts {
		if !blazeHostLabel.MatchString(part) {
			return false
		}
	}
	return true
}

func decodeBlazeProfile(message *controlEnvelope) (blazeProfile, error) {
	var p blazeProfile
	if message == nil || message.Kind != blazeProfileKind || message.Operation != "reload" ||
		message.CoreID != blazeCoreID || message.Generation == 0 || message.Generation > blazeMaxGeneration || message.Payload == nil {
		return p, errors.New("invalid BlazeCore profile envelope")
	}
	raw, err := json.Marshal(message.Payload.AsMap())
	if err != nil || len(raw) > 192000 {
		return p, errors.New("invalid BlazeCore profile payload")
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err = decoder.Decode(&p); err != nil || p.Revision < 1 || p.Revision > blazeMaxGeneration || p.Ports == nil || len(p.Ports) > 3 {
		return p, errors.New("invalid BlazeCore profile")
	}
	var trailing any
	if err = decoder.Decode(&trailing); err != io.EOF {
		return p, errors.New("invalid BlazeCore profile")
	}
	if err := validateBlazeNative(p.NativeEntries, p.Ports); err != nil {
		return p, err
	}
	if len(p.Ports) == 0 {
		if p.Host != nil || p.Certificate != "" || p.PrivateKey != "" {
			return p, errors.New("disabled profile contains TLS material")
		}
		return p, nil
	}
	if p.Host == nil || !blazeDNSName(*p.Host) || len(p.Certificate) > 65536 || len(p.PrivateKey) > 16384 {
		return p, errors.New("invalid BlazeCore TLS parameters")
	}
	cert, err := tls.X509KeyPair([]byte(p.Certificate), []byte(p.PrivateKey))
	if err != nil || len(cert.Certificate) == 0 {
		return p, errors.New("invalid BlazeCore TLS pair")
	}
	leaf, err := x509.ParseCertificate(cert.Certificate[0])
	now := time.Now()
	if err != nil || leaf.VerifyHostname(*p.Host) != nil || now.Before(leaf.NotBefore) || !now.Before(leaf.NotAfter) {
		return p, errors.New("BlazeCore TLS hostname or validity mismatch")
	}
	seen := map[int]bool{}
	for proto, port := range p.Ports {
		if (proto != "vless" && proto != "vmess" && proto != "trojan") || port < 1024 || port > 65535 || seen[port] {
			return p, errors.New("invalid BlazeCore managed port")
		}
		seen[port] = true
	}
	return p, nil
}

func materializeBlazeProfile(p blazeProfile, secret string) ([]byte, error) {
	raw, err := blazeManagedConfig(blazeContainerSocketDir, secret)
	if err != nil {
		return nil, err
	}
	var entries []map[string]any
	if err = json.Unmarshal(raw, &entries); err != nil {
		return nil, err
	}
	if len(p.Ports) == 0 {
		entries = append(entries, p.NativeEntries...)
		return json.Marshal(entries)
	}
	// Inline named PEMs are native BlazeCore entries. They live only inside
	// the owner-only file and never in Docker command arguments.
	entries = append(entries, map[string]any{"pem": "waylane-public-cert", "data": p.Certificate},
		map[string]any{"pem": "waylane-public-key", "data": p.PrivateKey})
	for _, protocol := range []string{"vless", "vmess", "trojan"} {
		port, ok := p.Ports[protocol]
		if !ok {
			continue
		}
		inner := map[string]any{"type": protocol, "managed_users": true}
		switch protocol {
		case "vless":
			inner["udp_enabled"] = false
		case "vmess":
			inner["cipher"] = "any"
			inner["udp_enabled"] = false
		}
		entries = append(entries, map[string]any{
			"name": "waylane-public-" + protocol, "address": fmt.Sprintf("0.0.0.0:%d", port), "transport": "tcp",
			"protocol": map[string]any{"type": "tls", "tls_targets": map[string]any{
				*p.Host: map[string]any{"cert": "waylane-public-cert", "key": "waylane-public-key", "protocol": inner},
			}},
		})
	}
	entries = append(entries, p.NativeEntries...)
	return json.Marshal(entries)
}

func readBlazePrivateFile(path string, limit int64) ([]byte, error) {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm() != 0600 || info.Size() > limit {
		return nil, errors.New("private BlazeCore file unavailable")
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil || int64(len(raw)) > limit {
		return nil, errors.New("invalid BlazeCore private file")
	}
	return raw, nil
}
func readBlazeProfileJournal(base string) (blazeProfileJournal, error) {
	var j blazeProfileJournal
	path := filepath.Join(base, "profile.json")
	if _, err := os.Lstat(path); errors.Is(err, os.ErrNotExist) {
		return j, nil
	}
	raw, err := readBlazePrivateFile(path, 4096)
	if err != nil {
		return j, err
	}
	if err = json.Unmarshal(raw, &j); err != nil || j.Revision < 1 || j.Revision > blazeMaxGeneration || !blazeDockerID.MatchString(j.Hash) ||
		(j.Status != "applied" && j.Status != "pending" && j.Status != "error") ||
		!blazeUUID.MatchString(j.Epoch) || j.NativeGeneration == 0 {
		return blazeProfileJournal{}, errors.New("invalid BlazeCore profile journal")
	}
	return j, nil
}
func saveBlazeProfileJournal(base string, j blazeProfileJournal) error {
	raw, err := json.Marshal(j)
	if err != nil {
		return err
	}
	return writeBlazePrivate(filepath.Join(base, "profile.json"), raw)
}
func blazeProfileFailure(revision int, code string) map[string]any {
	return map[string]any{"revision": float64(revision), "status": "error", "error_code": code}
}
func blazeProfileSuccess(revision int, runtime blazeRuntimeSnapshot) map[string]any {
	return map[string]any{"revision": float64(revision), "status": "applied", "epoch": runtime.Epoch,
		"native_generation": strconv.FormatUint(*runtime.Generation, 10)}
}
func (r *blazeChildRuntime) CheckProfile(ctx context.Context, generation int, image string) error {
	if !blazeManagedImage(image) {
		return errors.New("managed Stable image required")
	}
	base, err := r.generationDir(generation)
	if err != nil {
		return err
	}
	config := filepath.Join(base, "config")
	if blazePrivateSubdir(config) != nil {
		return errors.New("private config directory unavailable")
	}
	args := append([]string{"run", "--rm", "--network", "none"}, blazeContainerArgs()...)
	_, err = r.run(ctx, 30*time.Second, append(args, "--mount", "type=bind,source="+config+",target=/etc/blazecore,readonly",
		"--mount", "type=bind,source="+filepath.Join(base, "run")+",target="+blazeContainerSocketDir+",readonly",
		image, "check", "/etc/blazecore/candidate.json")...)
	return err
}

func (d *blazeCoreDriver) ApplyProfile(ctx context.Context, message *controlEnvelope) map[string]any {
	p, err := decodeBlazeProfile(message)
	if err != nil {
		// If the revision itself is malformed, no receipt can be correlated.
		if p.Revision < 1 || p.Revision > blazeMaxGeneration {
			return nil
		}
		return blazeProfileFailure(p.Revision, "invalid_profile")
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	state, m, err := d.accessTarget(ctx)
	if err != nil || uint64(state.AppliedGeneration) != message.Generation {
		return blazeProfileFailure(p.Revision, "profile_unavailable")
	}
	engine, ok := d.engine.(blazeProfileEngine)
	if !ok {
		return blazeProfileFailure(p.Revision, "profile_unavailable")
	}
	base := filepath.Join(d.stateDir, "blazecore", fmt.Sprintf("g-%d", state.AppliedGeneration))
	configDir := filepath.Join(base, "config")
	if blazePrivateSubdir(base) != nil || blazePrivateSubdir(configDir) != nil {
		return blazeProfileFailure(p.Revision, "profile_unavailable")
	}
	candidate, err := materializeBlazeProfile(p, m.secret)
	if err != nil {
		return blazeProfileFailure(p.Revision, "invalid_profile")
	}
	digest := sha256.Sum256(candidate)
	hash := hex.EncodeToString(digest[:])
	j, err := readBlazeProfileJournal(base)
	if err != nil {
		return blazeProfileFailure(p.Revision, "profile_unavailable")
	}
	if j.NativeConfig && p.NativeEntries == nil {
		return blazeProfileFailure(p.Revision, "invalid_profile")
	}
	if p.Revision < j.Revision {
		return blazeProfileFailure(p.Revision, "stale_profile")
	}
	if p.Revision == j.Revision && j.Hash != hash {
		return blazeProfileFailure(p.Revision, "profile_conflict")
	}
	current, err := m.Runtime(ctx)
	if err != nil {
		return blazeProfileFailure(p.Revision, "profile_unavailable")
	}
	activePath := filepath.Join(configDir, "config.json")
	previous, err := readBlazePrivateFile(activePath, 192000)
	if err != nil {
		return blazeProfileFailure(p.Revision, "profile_unavailable")
	}
	if j.Status == "pending" || j.ErrorCode == "profile_uncertain" {
		// An interrupted apply cannot be blindly replayed or treated as
		// success. The operator must stop/redeploy the uncertain child.
		return blazeProfileFailure(p.Revision, "profile_uncertain")
	}
	if p.Revision == j.Revision {
		if j.Status != "applied" {
			return blazeProfileFailure(p.Revision, j.ErrorCode)
		}
		if !bytes.Equal(previous, candidate) ||
			(current.Epoch == j.Epoch && *current.Generation != j.NativeGeneration) {
			return blazeProfileFailure(p.Revision, "profile_uncertain")
		}
		// After process restart the same persisted config is loaded; the
		// new native epoch is reported only after readiness.
		j.Epoch = current.Epoch
		j.NativeGeneration = *current.Generation
		if saveBlazeProfileJournal(base, j) != nil {
			return blazeProfileFailure(p.Revision, "profile_uncertain")
		}
		return blazeProfileSuccess(p.Revision, current)
	}
	staged := filepath.Join(configDir, "candidate.json")
	if writeBlazePrivate(staged, candidate) != nil {
		return blazeProfileFailure(p.Revision, "profile_unavailable")
	}
	defer os.Remove(staged)
	if engine.CheckProfile(ctx, state.AppliedGeneration, state.Image) != nil {
		return blazeProfileFailure(p.Revision, "profile_preflight")
	}
	j = blazeProfileJournal{Revision: p.Revision, Hash: hash, Status: "pending", Epoch: current.Epoch,
		NativeGeneration: *current.Generation, NativeConfig: len(p.NativeEntries) > 0}
	for _, protocol := range []string{"vless", "vmess", "trojan"} {
		if _, ok := p.Ports[protocol]; ok {
			j.Protocols = append(j.Protocols, protocol)
		}
	}
	if saveBlazeProfileJournal(base, j) != nil {
		return blazeProfileFailure(p.Revision, "profile_unavailable")
	}
	if writeBlazePrivate(activePath, candidate) != nil {
		return blazeProfileFailure(p.Revision, "profile_uncertain")
	}
	applied, applyErr := m.Reload(ctx, current)
	observed, observeErr := m.Runtime(ctx)
	if applyErr == nil && observeErr == nil && observed.Epoch == current.Epoch && *observed.Generation == applied {
		j.Status = "applied"
		j.Epoch = observed.Epoch
		j.NativeGeneration = applied
		if saveBlazeProfileJournal(base, j) != nil {
			return blazeProfileFailure(p.Revision, "profile_uncertain")
		}
		return blazeProfileSuccess(p.Revision, observed)
	}
	// Restore the last accepted on-disk config. A transport timeout may
	// have applied the candidate; only a definite rejection and unchanged
	// native epoch/generation prove the old runtime survived.
	code := "profile_uncertain"
	if writeBlazePrivate(activePath, previous) == nil &&
		(errors.Is(applyErr, errBlazeRejected) || errors.Is(applyErr, errBlazeConflict)) &&
		observeErr == nil && observed.Epoch == current.Epoch && *observed.Generation == *current.Generation {
		code = "profile_rejected"
	}
	j.Status = "error"
	j.ErrorCode = code
	if saveBlazeProfileJournal(base, j) != nil {
		return blazeProfileFailure(p.Revision, "profile_uncertain")
	}
	return blazeProfileFailure(p.Revision, code)
}
