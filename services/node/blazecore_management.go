package main

// Published BlazeCore management is local to the owned Core. No HTTP listener,
// credentials, destinations or raw management responses are forwarded to Panel.
import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"time"
)

const blazeStableVersion = "BlazeCore 0.1.3"
const blazeStableImage = "ghcr.io/arthurkoba/blazecore@sha256:dd39f14b937ac842ee9dc280b0d3acd541338b75897a5b50fea21eedde3b14c3"
const blazeManagementCapability = "blazecore.management.v1"
const blazeReleaseSelectionCapability = "blazecore.release-selection.v1"
const blazeManagedConfigJSON = `[{"name":"waylane-blazecore-pilot","path":"/run/waylane-blazecore/proxy.sock","protocol":{"type":"socks","udp_enabled":false}},{"name":"waylane-blazecore-managed","path":"/run/waylane-blazecore/vless.sock","protocol":{"type":"vless","managed_users":true,"udp_enabled":false}}]`

var blazeUUID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
var blazeSecretRE = regexp.MustCompile(`^[0-9a-f]{64}$`)
var errBlazeConflict = errors.New("BlazeCore management revision conflict")
var errBlazeRejected = errors.New("BlazeCore management rejected candidate")

// Every official immutable image must provide the authenticated local management
// contract. Unsupported releases fail preflight instead of silently losing
// subscriber admission and traffic counters on a channel switch.
func blazeManagedImage(image string) bool {
	return blazeImageRE.MatchString(image) || blazeOfficialImageRE.MatchString(image) || image == blazeArchiveLauncher
}

func blazeConfigForImage(image string) string {
	if blazeOfficialImageRE.MatchString(image) || image == blazeArchiveLauncher {
		return blazeManagedDocumentConfigJSON
	}
	if blazeManagedImage(image) {
		return blazeManagedConfigJSON
	}
	return blazeConfigJSON
}

// Both Stable and Nightly are versioned. The exact Stable 0.1.3 build remains
// pinned; other releases must report a supported semantic version. Management
// readiness is separately authenticated before a Core is considered healthy.
var blazeVersionRE = regexp.MustCompile("^BlazeCore [0-9]+\\.[0-9]+\\.[0-9]+(?:\\+g[0-9a-f]{12})?$")

func blazeVersionMatches(image, version string) bool {
	if image == blazeStableImage {
		return version == blazeStableVersion
	}
	return blazeImageRE.MatchString(image) && blazeVersionRE.MatchString(version)
}

func newBlazeSecret() (string, error) {
	var secret [32]byte
	if _, err := rand.Read(secret[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(secret[:]), nil
}

// Only the Node-generated local file contains the management bearer.
// The supplied directory is the child path (or a private temporary test path).
func blazeManagedConfig(dir, secret string) ([]byte, error) {
	if !filepath.IsAbs(dir) || !blazeSecretRE.MatchString(secret) {
		return nil, errors.New("invalid private BlazeCore management settings")
	}
	var entries []map[string]any
	if err := json.Unmarshal([]byte(blazeManagedConfigJSON), &entries); err != nil {
		return nil, err
	}
	entries[0]["path"] = filepath.Join(dir, "proxy.sock")
	entries[1]["path"] = filepath.Join(dir, "vless.sock")
	entries = append(entries, map[string]any{"clash_api_path": filepath.Join(dir, "admin.sock"), "secret": secret, "management_api": true})
	return json.Marshal(entries)
}

// The v1 schema is used for official OCI bootstrap and capability-verified
// live candidates. Legacy images continue to use their existing bootstrap.
const blazeManagedDocumentConfigJSON = `{"version":1,"inbounds":{"waylane-blazecore-pilot":{"path":"/run/waylane-blazecore/proxy.sock","protocol":{"type":"socks","udp_enabled":false},"routing":"waylane-direct"},"waylane-blazecore-managed":{"path":"/run/waylane-blazecore/vless.sock","protocol":{"type":"vless","managed_users":true,"udp_enabled":false},"routing":"waylane-direct"}},"outbounds":{"direct":{"protocol":{"type":"direct"}}},"routing":{"waylane-direct":{"rules":[],"default":{"type":"route","target":"direct"}}}}`

func blazeManagedDocumentConfig(dir, secret string) ([]byte, error) {
	if !filepath.IsAbs(dir) || !blazeSecretRE.MatchString(secret) {
		return nil, errors.New("invalid private BlazeCore management settings")
	}
	var doc map[string]any
	if err := json.Unmarshal([]byte(blazeManagedDocumentConfigJSON), &doc); err != nil {
		return nil, err
	}
	inputs := nativeMap(doc["inbounds"])
	nativeMap(inputs["waylane-blazecore-pilot"])["path"] = filepath.Join(dir, "proxy.sock")
	nativeMap(inputs["waylane-blazecore-managed"])["path"] = filepath.Join(dir, "vless.sock")
	doc["management"] = map[string]any{"listeners": map[string]any{"waylane-admin": map[string]any{
		"path": filepath.Join(dir, "admin.sock"), "secret": secret, "management_api": true,
	}}}
	return json.Marshal(doc)
}

type blazeRuntimeSnapshot struct {
	Epoch           string  `json:"epoch"`
	Generation      *uint64 `json:"generation"`
	Ready           bool    `json:"ready"`
	AntiDPIFailures uint64  `json:"anti_dpi_failures,omitempty"`
}
type blazeSubjectSnapshot struct {
	Subject        string  `json:"subject"`
	ExpiresAt      *uint64 `json:"expires_at"`
	ActiveSessions uint64  `json:"active_sessions"`
	Upload         string  `json:"upload"`
	Download       string  `json:"download"`
}
type blazeAccessSnapshot struct {
	Tag        string                 `json:"tag,omitempty"`
	Generation uint64                 `json:"generation,omitempty"`
	Epoch      string                 `json:"epoch"`
	Revision   uint64                 `json:"revision"`
	Subjects   []blazeSubjectSnapshot `json:"subjects"`
}
type blazeCredential struct {
	Protocol string `json:"protocol"`
	UUID     string `json:"uuid,omitempty"`
	Password string `json:"password,omitempty"`
	Username string `json:"username,omitempty"`
}
type blazeGrant struct {
	Subject     string            `json:"subject"`
	Credentials []blazeCredential `json:"credentials"`
	ExpiresAt   uint64            `json:"expires_at"`
}
type blazeAccessReceipt struct {
	Epoch    string `json:"epoch"`
	Revision uint64 `json:"revision"`
	Replay   bool   `json:"replay"`
}
type blazeManagement struct {
	socket string
	secret string
}

func blazeDocumentManagementPath(path string) bool {
	return path == "/v1/runtime/capabilities" || path == "/v1/runtime/config/preview" || path == "/v1/runtime/config"
}

func (m blazeManagement) request(ctx context.Context, method, path string, body any, result any) error {
	if !filepath.IsAbs(m.socket) || !blazeSecretRE.MatchString(m.secret) {
		return errors.New("invalid BlazeCore management endpoint")
	}
	info, err := os.Lstat(m.socket)
	if err != nil || info.Mode()&os.ModeSocket == 0 || info.Mode().Perm() != 0600 {
		return errors.New("private BlazeCore management socket unavailable")
	}
	var raw []byte
	if body != nil {
		raw, err = json.Marshal(body)
		if err != nil || len(raw) > 4*1024*1024 {
			return errors.New("invalid BlazeCore management request")
		}
	}
	work, cancel := context.WithTimeout(ctx, 35*time.Second)
	defer cancel()
	tr := &http.Transport{DisableKeepAlives: true, DialContext: func(c context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{Timeout: time.Second}).DialContext(c, "unix", m.socket)
	}}
	defer tr.CloseIdleConnections()
	client := &http.Client{Transport: tr, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	req, err := http.NewRequestWithContext(work, method, "http://blazecore.local"+path, bytes.NewReader(raw))
	if err != nil {
		return errors.New("invalid BlazeCore management request")
	}
	req.Header.Set("Authorization", "Bearer "+m.secret)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := client.Do(req)
	if err != nil {
		return errors.New("BlazeCore management request failed")
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case http.StatusOK:
	case http.StatusConflict:
		return errBlazeConflict
	case http.StatusNotFound, http.StatusMethodNotAllowed:
		if blazeDocumentManagementPath(path) {
			return errBlazeUnsupported
		}
		return errors.New("BlazeCore management request not accepted")
	case http.StatusUnprocessableEntity:
		if blazeDocumentManagementPath(path) {
			var rejection struct {
				Status string `json:"status"`
			}
			if json.NewDecoder(io.LimitReader(res.Body, 65536)).Decode(&rejection) == nil && rejection.Status == "restart_required" {
				return errBlazeRestartRequired
			}
		}
		return errBlazeRejected
	default:
		return errors.New("BlazeCore management request not accepted")
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, 4*1024*1024+1))
	if err != nil || len(data) > 4*1024*1024 {
		return errors.New("BlazeCore management response invalid")
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err = decoder.Decode(result); err != nil {
		return errors.New("BlazeCore management response invalid")
	}
	var trailing any
	if err = decoder.Decode(&trailing); err != io.EOF {
		return errors.New("BlazeCore management response invalid")
	}
	return nil
}

func (m blazeManagement) Runtime(ctx context.Context) (blazeRuntimeSnapshot, error) {
	var out blazeRuntimeSnapshot
	err := m.request(ctx, http.MethodGet, "/v1/runtime", nil, &out)
	if err != nil {
		return out, err
	}
	if !blazeUUID.MatchString(out.Epoch) || !out.Ready || out.Generation == nil || *out.Generation == 0 {
		return out, errors.New("BlazeCore runtime not ready")
	}
	return out, nil
}

// Reload uses the caller's observed epoch and generation. No blind retries;
// a timeout/transport error requires reading Runtime before reconciliation.
func (m blazeManagement) Reload(ctx context.Context, previous blazeRuntimeSnapshot) (uint64, error) {
	if !blazeUUID.MatchString(previous.Epoch) || previous.Generation == nil || !previous.Ready {
		return 0, errors.New("missing confirmed BlazeCore runtime")
	}
	var out struct {
		Epoch      string `json:"epoch"`
		Generation uint64 `json:"generation"`
	}
	err := m.request(ctx, http.MethodPost, "/v1/runtime/reload", map[string]any{"epoch": previous.Epoch, "generation": *previous.Generation}, &out)
	if err != nil {
		return 0, err
	}
	if out.Epoch != previous.Epoch || out.Generation <= *previous.Generation {
		return 0, errors.New("unconfirmed BlazeCore reload")
	}
	return out.Generation, nil
}

func (m blazeManagement) Access(ctx context.Context) (blazeAccessSnapshot, error) {
	var wire struct {
		Epoch    string                 `json:"epoch"`
		Revision *uint64                `json:"revision"`
		Subjects []blazeSubjectSnapshot `json:"subjects"`
	}
	if err := m.request(ctx, http.MethodGet, "/v1/inbound-access", nil, &wire); err != nil {
		return blazeAccessSnapshot{}, err
	}
	if !blazeUUID.MatchString(wire.Epoch) || wire.Revision == nil || wire.Subjects == nil || len(wire.Subjects) > 4096 {
		return blazeAccessSnapshot{}, errors.New("invalid BlazeCore access snapshot")
	}
	out := blazeAccessSnapshot{Epoch: wire.Epoch, Revision: *wire.Revision, Subjects: wire.Subjects}
	seen := map[string]bool{}
	for _, s := range out.Subjects {
		up, e1 := strconv.ParseUint(s.Upload, 10, 64)
		down, e2 := strconv.ParseUint(s.Download, 10, 64)
		if !blazeUUID.MatchString(s.Subject) || seen[s.Subject] || s.ActiveSessions > 64 || e1 != nil || e2 != nil ||
			strconv.FormatUint(up, 10) != s.Upload || strconv.FormatUint(down, 10) != s.Download {
			return blazeAccessSnapshot{}, errors.New("invalid BlazeCore subject snapshot")
		}
		seen[s.Subject] = true
	}
	return out, nil
}

// Local primitives only. The caller must supply authorized grants and their
// expiry; this adapter is not an entitlement source or a public admin API.
func (m blazeManagement) change(ctx context.Context, previous blazeAccessSnapshot, change any) (blazeAccessReceipt, error) {
	var out struct {
		Epoch    string  `json:"epoch"`
		Revision *uint64 `json:"revision"`
		Replay   *bool   `json:"replay"`
	}
	if !blazeUUID.MatchString(previous.Epoch) || previous.Revision == ^uint64(0) {
		return blazeAccessReceipt{}, errors.New("missing or exhausted BlazeCore access revision")
	}
	err := m.request(ctx, http.MethodPost, "/v1/inbound-access", map[string]any{"epoch": previous.Epoch, "revision": previous.Revision, "change": change}, &out)
	if err != nil {
		return blazeAccessReceipt{}, err
	}
	if out.Epoch != previous.Epoch || out.Revision == nil || out.Replay == nil || *out.Revision != previous.Revision+1 {
		return blazeAccessReceipt{}, errors.New("unconfirmed BlazeCore access change")
	}
	return blazeAccessReceipt{Epoch: out.Epoch, Revision: *out.Revision, Replay: *out.Replay}, nil
}
func (m blazeManagement) Upsert(ctx context.Context, previous blazeAccessSnapshot, grant blazeGrant) (blazeAccessReceipt, error) {
	return m.change(ctx, previous, map[string]any{"op": "upsert", "grant": grant})
}
func (m blazeManagement) Revoke(ctx context.Context, previous blazeAccessSnapshot, subject string) (blazeAccessReceipt, error) {
	return m.change(ctx, previous, map[string]any{"op": "revoke", "subject": subject})
}
func (m blazeManagement) Replace(ctx context.Context, previous blazeAccessSnapshot, grants []blazeGrant) (blazeAccessReceipt, error) {
	if grants == nil || len(grants) > 4096 {
		return blazeAccessReceipt{}, errors.New("explicit bounded BlazeCore grant list required")
	}
	return m.change(ctx, previous, map[string]any{"op": "replace", "grants": grants})
}

// Read the bearer from the owner-only file, never from command line/env.
func blazeManagementForGeneration(base string) (blazeManagement, error) {
	var m blazeManagement
	run := filepath.Join(base, "run")
	if blazePrivateSubdir(base) != nil || blazePrivateSubdir(run) != nil {
		return m, errors.New("invalid BlazeCore runtime directory")
	}
	path := filepath.Join(base, "admin-token")
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm() != 0600 || info.Size() != 64 {
		return m, errors.New("invalid private BlazeCore bearer file")
	}
	raw, err := os.ReadFile(path)
	if err != nil || !blazeSecretRE.Match(raw) {
		return m, errors.New("invalid private BlazeCore bearer")
	}
	return blazeManagement{socket: filepath.Join(run, "admin.sock"), secret: string(raw)}, nil
}
