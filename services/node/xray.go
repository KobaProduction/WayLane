package main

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
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const xrayChildName = "waylane-xray"
const xrayDefaultVersion = "26.10.21"

var xrayTagRE = regexp.MustCompile(`^\d{2}\.\d{1,2}\.\d{1,2}$`)

type xrayDesired struct {
	Configured         bool              `json:"configured"`
	Generation         int               `json:"generation"`
	AppliedGeneration  int               `json:"applied_generation"`
	Action             string            `json:"action"`
	ImageVersion       string            `json:"image_version"`
	ImagePin           string            `json:"image_pin,omitempty"`
	Region             string            `json:"region"`
	Config             json.RawMessage   `json:"config"`
	TLSCertificates    []xrayTLSMaterial `json:"tls_certificates"`
	ManagedInboundTags []string          `json:"managed_inbound_tags,omitempty"`
}

type xrayTLSMaterial struct {
	InboundTag  string `json:"inbound_tag"`
	Revision    int    `json:"revision"`
	Certificate string `json:"certificate"`
	PrivateKey  string `json:"private_key"`
}

type xrayLocalState struct {
	Generation      int             `json:"generation"`
	ImageVersion    string          `json:"image_version"`
	ImagePin        string          `json:"image_pin,omitempty"`
	Config          json.RawMessage `json:"config"`
	Status          string          `json:"status"`
	Error           string          `json:"error,omitempty"`
	SyncFingerprint string          `json:"sync_fingerprint,omitempty"`
}

func xrayImage(version string) (string, error) {
	if !xrayTagRE.MatchString(version) {
		return "", fmt.Errorf("invalid pinned official Xray version")
	}
	return "ghcr.io/xtls/xray-core:" + version, nil
}

// Pinned releases must not be silently downgraded to a mutable tag by
// ordinary live reconfiguration, managed synchronization, or rollback.
func (s xrayLocalState) imageForVersion(version string) (string, error) {
	if s.ImageVersion == version && s.ImagePin != "" {
		if !xrayReleaseImageRE.MatchString(s.ImagePin) || !validXrayReleaseVersion(version) {
			return "", errors.New("invalid installed Xray release digest")
		}
		return s.ImagePin, nil
	}
	return xrayImage(version)
}

// A backend pin is a fence, not authority to replace an unknown installed
// runtime. Only the authenticated typed installation may create a new pin.
func (d xrayDesired) matchesInstalledPin(s xrayLocalState) bool {
	if s.ImagePin != "" && d.ImageVersion != "" && d.ImageVersion != s.ImageVersion {
		return false // a release change requires the typed install operation
	}
	return d.ImagePin == "" || (xrayReleaseImageRE.MatchString(d.ImagePin) &&
		validXrayReleaseVersion(d.ImageVersion) && s.ImageVersion == d.ImageVersion && s.ImagePin == d.ImagePin)
}

func validXrayConfig(payload json.RawMessage) error {
	if len(payload) == 0 || len(payload) > 512000 {
		return errors.New("Xray config absent or too large")
	}
	var document map[string]json.RawMessage
	if err := json.Unmarshal(payload, &document); err != nil {
		return fmt.Errorf("invalid Xray JSON: %w", err)
	}
	var inbounds, outbounds []json.RawMessage
	if err := json.Unmarshal(document["inbounds"], &inbounds); err != nil || len(inbounds) == 0 {
		return errors.New("Xray needs nonempty inbounds")
	}
	if err := json.Unmarshal(document["outbounds"], &outbounds); err != nil || len(outbounds) == 0 {
		return errors.New("Xray needs nonempty outbounds")
	}
	return nil
}

func privateXrayFile(dir, filename string) (string, error) {
	if dir == "" || !filepath.IsAbs(dir) {
		return "", errors.New("private absolute Agent state directory required")
	}
	path := filepath.Join(dir, "xray")
	if err := os.MkdirAll(path, 0700); err != nil {
		return "", err
	}
	return filepath.Join(path, filename), nil
}

func writePrivateFile(path string, content []byte) error {
	if err := os.WriteFile(path+".next", content, 0600); err != nil {
		return err
	}
	return os.Rename(path+".next", path)
}

// materializeXrayTLS writes private key/certificate pairs to generation-scoped
// files that are read-only in the child. The ordinary desired config, Agent
// state JSON and the admin API NEVER contain the injected private key.
func materializeXrayTLS(dir string, generation int, raw json.RawMessage,
	materials []xrayTLSMaterial, address string) (json.RawMessage, error) {
	return mapXrayTLS(dir, generation, raw, materials, address, installXrayTLS)
}

func installXrayTLS(path string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	return writePrivateFile(path, data)
}

func mapXrayTLS(dir string, generation int, raw json.RawMessage, materials []xrayTLSMaterial,
	address string, materialFile func(string, []byte) error) (json.RawMessage, error) {
	// Agent owns the internal gRPC control API. It is available only from
	// within the Xray child container through its private Unix socket.
	// Even cores with no TLS bindings need this for live routing/user updates.
	if len(materials) == 0 {
		return injectXrayControlAPI(raw, address)
	}
	if generation < 1 || len(materials) > 64 {
		return nil, errors.New("invalid Xray certificate generation")
	}
	var config map[string]any
	if err := json.Unmarshal(raw, &config); err != nil {
		return nil, err
	}
	inbounds, ok := config["inbounds"].([]any)
	if !ok {
		return nil, errors.New("Xray inbounds missing")
	}
	path, err := privateXrayFile(dir, "certificates")
	if err != nil {
		return nil, err
	}
	seen := make(map[string]bool)
	for _, material := range materials {
		if seen[material.InboundTag] || material.InboundTag == "" || material.Revision < 1 {
			return nil, errors.New("duplicate or invalid managed TLS inbound")
		}
		seen[material.InboundTag] = true
		if len(material.Certificate) > 65536 || len(material.PrivateKey) > 16384 {
			return nil, errors.New("managed TLS material too large")
		}
		pair, err := tls.X509KeyPair([]byte(material.Certificate), []byte(material.PrivateKey))
		if err != nil {
			return nil, errors.New("managed TLS key does not match certificate")
		}
		leaf, err := x509.ParseCertificate(pair.Certificate[0])
		if err != nil || !time.Now().Before(leaf.NotAfter) {
			return nil, errors.New("managed TLS certificate expired or invalid")
		}
		var matched map[string]any
		for _, value := range inbounds {
			inbound, ok := value.(map[string]any)
			if !ok || inbound["tag"] != material.InboundTag {
				continue
			}
			if matched != nil {
				return nil, errors.New("duplicate Xray inbound tag")
			}
			matched = inbound
		}
		if matched == nil {
			return nil, errors.New("managed TLS inbound missing")
		}
		stream, ok := matched["streamSettings"].(map[string]any)
		if !ok || stream["security"] != "tls" {
			return nil, errors.New("managed TLS inbound is not TLS")
		}
		fingerprint := sha256.Sum256([]byte(material.InboundTag))
		materialID := sha256.Sum256([]byte(material.Certificate + "\x00" + material.PrivateKey))
		// Stable content-addressed private files mean routing-only generations
		// keep the same TLS filenames and do not replace a healthy inbound.
		directoryName := "material-" + hex.EncodeToString(materialID[:12])
		release := filepath.Join(path, directoryName)
		name := hex.EncodeToString(fingerprint[:12])
		certificateName := name + ".pem"
		keyName := name + ".key"
		if err := materialFile(filepath.Join(release, certificateName), []byte(material.Certificate)); err != nil {
			return nil, err
		}
		if err := materialFile(filepath.Join(release, keyName), []byte(material.PrivateKey)); err != nil {
			return nil, err
		}
		settings, ok := stream["tlsSettings"].(map[string]any)
		if !ok {
			settings = map[string]any{}
			stream["tlsSettings"] = settings
		}
		settings["certificates"] = []map[string]any{{
			"certificateFile": fmt.Sprintf("/etc/waylane-xray/certificates/%s/%s", directoryName, certificateName),
			"keyFile":         fmt.Sprintf("/etc/waylane-xray/certificates/%s/%s", directoryName, keyName),
		}}
	}
	materialized, err := json.Marshal(config)
	if err != nil {
		return nil, err
	}
	return injectXrayControlAPI(materialized, address)
}

func readXrayState(dir string) (xrayLocalState, error) {
	path, err := privateXrayFile(dir, "state.json")
	if err != nil {
		return xrayLocalState{}, err
	}
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return xrayLocalState{}, nil
	}
	if err != nil {
		return xrayLocalState{}, err
	}
	var state xrayLocalState
	err = json.Unmarshal(data, &state)
	return state, err
}

func saveXrayState(dir string, state xrayLocalState) error {
	path, err := privateXrayFile(dir, "state.json")
	if err != nil {
		return err
	}
	contents, err := json.Marshal(state)
	if err != nil {
		return err
	}
	return writePrivateFile(path, contents)
}

func dockerXray(ctx context.Context, socket string, timeout time.Duration, args ...string) error {
	if socket != "/run/user/1000/docker.sock" {
		return errors.New("unexpected Docker socket")
	}
	c, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := exec.CommandContext(c, "docker", append([]string{"--host", "unix://" + socket}, args...)...)
	// Avoid exposing Xray credentials/config in command output.
	var stderr bytes.Buffer
	cmd.Stdout = io.Discard
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		detail := strings.ToLower(stderr.String())
		if len(detail) > 180 {
			detail = detail[:180]
		}
		if strings.Contains(detail, "not found") || strings.Contains(detail, "no such container") {
			return fmt.Errorf("docker Xray container missing: %w", err)
		}
		return fmt.Errorf("Xray Docker operation failed: %w", err)
	}
	return nil
}

func startXrayContainer(ctx context.Context, socket, image, configFile string) error {
	// Root here is only inside the private rootless Docker's user namespace,
	// never the host root; required to read mode-0600 mounted Xray config.
	args := []string{"run", "-d", "--name", xrayChildName}
	if xrayReleaseImageRE.MatchString(image) {
		args = append(args, "--pull", "never")
	}
	return dockerXray(ctx, socket, 45*time.Second, append(args,
		"--restart", "on-failure:3", "--network", "host",
		"--read-only", "--cap-drop", "ALL",
		"--security-opt", "no-new-privileges", "--tmpfs", xrayControlTmpfs,
		"--user", "0:0",
		"--mount", "type=bind,source="+configFile+",target=/usr/local/etc/xray/config.json,readonly",
		"--mount", "type=bind,source="+filepath.Dir(configFile)+",target=/etc/waylane-xray,readonly",
		image, "run", "-config", "/usr/local/etc/xray/config.json")...)
}

func ensureXrayImage(ctx context.Context, socket, dir, image string) error {
	if xrayReleaseImageRE.MatchString(image) {
		runtime := xrayReleaseRuntime{dir: dir, socket: socket}
		_, err := runtime.stagePinned(ctx, image)
		return err
	}
	coreProgress(ctx, "pulling")
	return dockerXray(ctx, socket, 180*time.Second, "pull", image)
}

func checkXrayCandidate(ctx context.Context, socket, dir, image string, desired xrayDesired, materialized []byte) error {
	checked, _ := ctx.Value(xrayBootstrapKey{}).(*checkedBootstrap)
	if checked != nil && desired.Action == "deploy" && checked.image == image && checked.version == desired.ImageVersion && bytes.Equal(checked.config, materialized) {
		return nil
	}
	// Live reconfiguration may not pull an image or restart a child.
	if desired.Action != "reconfigure" {
		if err := ensureXrayImage(ctx, socket, dir, image); err != nil {
			return err
		}
	}
	coreProgress(ctx, "verifying")
	staged, err := privateXrayFile(dir, "candidate.json")
	if err != nil {
		return err
	}
	if err := writePrivateFile(staged, materialized); err != nil {
		return err
	}
	args := []string{"run", "--rm", "--network", "host", "--read-only"}
	if xrayReleaseImageRE.MatchString(image) {
		args = append(args, "--pull", "never")
	}
	err = dockerXray(ctx, socket, 45*time.Second, append(args,
		"--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--tmpfs", xrayControlTmpfs,
		"--user", "0:0",
		"--mount", "type=bind,source="+staged+",target=/usr/local/etc/xray/config.json,readonly",
		"--mount", "type=bind,source="+filepath.Dir(staged)+",target=/etc/waylane-xray,readonly",
		image, "run", "-test", "-config", "/usr/local/etc/xray/config.json")...)
	if err != nil {
		return fmt.Errorf("Xray configuration rejected: %w", err)
	}
	return nil
}

func applyXrayDesired(ctx context.Context, socket, dir string, current xrayLocalState, desired xrayDesired) (xrayLocalState, error) {
	next := current
	next.Generation = desired.Generation
	next.SyncFingerprint = ""
	next.Status = "error"
	next.Error = ""
	if desired.Action == "stop" {
		err := dockerXray(ctx, socket, 20*time.Second, "stop", "-t", "5", xrayChildName)
		if err == nil {
			next.Status = "stopped"
		}
		return next, err
	}
	if desired.Action == "restart" {
		err := dockerXray(ctx, socket, 25*time.Second, "restart", "-t", "5", xrayChildName)
		if err == nil {
			next.Status = "running"
		}
		return next, err
	}
	if desired.Action != "deploy" && desired.Action != "update" && desired.Action != "reconfigure" {
		return next, errors.New("Xray action not allowed")
	}
	image, err := current.imageForVersion(desired.ImageVersion)
	if err != nil {
		return next, err
	}
	if err := validXrayConfig(desired.Config); err != nil && !(string(desired.Config) == xrayBootstrap && xrayReleaseImageRE.MatchString(image)) {
		return next, err
	}
	address := xrayControlSocket
	if desired.Action == "reconfigure" {
		address, err = runtimeXrayControlAddress(dir)
		if err != nil {
			return next, errLiveRequiresRestart
		}
	}
	materialized, err := materializeXrayTLS(dir, desired.Generation, desired.Config, desired.TLSCertificates, address)
	if err != nil {
		return next, err
	}
	if err := checkXrayCandidate(ctx, socket, dir, image, desired, materialized); err != nil {
		return next, err
	}
	configFile, err := privateXrayFile(dir, "config.json")
	if err != nil {
		return next, err
	}
	if desired.Action == "reconfigure" {
		if err := applyXrayLive(ctx, socket, dir, current, desired, materialized); err != nil {
			return next, err
		}
		next.Status = "running"
		next.ImageVersion = desired.ImageVersion
		next.Config = append(json.RawMessage(nil), desired.Config...)
		return next, nil
	}
	if err := dockerXray(ctx, socket, 20*time.Second, "stop", "-t", "5", xrayChildName); err != nil {
		// An absent pre-existing child is normal on a first deployment.
		if !strings.Contains(err.Error(), "container missing") {
			return next, err
		}
	}
	if err := dockerXray(ctx, socket, 15*time.Second, "rm", xrayChildName); err != nil && !strings.Contains(err.Error(), "container missing") {
		return next, err
	}
	coreProgress(ctx, "starting")
	previousRuntimeConfig, previousConfigErr := os.ReadFile(configFile)
	if previousConfigErr != nil && !errors.Is(previousConfigErr, os.ErrNotExist) {
		return next, previousConfigErr
	}
	restorePrevious := func() {
		if current.ImageVersion == "" || len(current.Config) == 0 {
			return
		}
		oldImage, valid := current.imageForVersion(current.ImageVersion)
		if valid != nil {
			return
		}
		// The prior materialized runtime file references its own immutable
		// generation-scoped TLS files. Never restore raw JSON in its place.
		if len(previousRuntimeConfig) > 0 {
			_ = writePrivateFile(configFile, previousRuntimeConfig)
			_ = startXrayContainer(ctx, socket, oldImage, configFile)
		}
	}
	if err := writePrivateFile(configFile, materialized); err != nil {
		restorePrevious()
		return next, err
	}

	if err := startXrayContainer(ctx, socket, image, configFile); err != nil {
		restorePrevious()
		return next, err
	}
	// The Docker API returning a container ID does not prove Xray booted.
	// Require it to remain running briefly before accepting the generation.
	select {
	case <-time.After(2 * time.Second):
	case <-ctx.Done():
		return next, ctx.Err()
	}
	checkCtx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	check := exec.CommandContext(checkCtx, "docker", "--host", "unix://"+socket,
		"inspect", "--format", "{{.State.Running}}", xrayChildName)
	output, checkErr := check.Output()
	if checkErr != nil || strings.TrimSpace(string(output)) != "true" {
		_ = dockerXray(ctx, socket, 15*time.Second, "rm", "-f", xrayChildName)
		restorePrevious()
		return next, errors.New("Xray failed its post-start readiness check")
	}
	// Require the child to answer its own private control API after startup.
	if err := dockerXray(ctx, socket, 8*time.Second, "exec", xrayChildName,
		"/usr/local/bin/xray", "api", "statsquery", "-s", xrayControlTarget(address), "-pattern", "user>>>", "-reset=false"); err != nil {
		_ = dockerXray(ctx, socket, 15*time.Second, "rm", "-f", xrayChildName)
		restorePrevious()
		return next, errors.New("Xray private control API failed readiness")
	}
	next.Status = "running"
	next.ImageVersion = desired.ImageVersion
	if !xrayReleaseImageRE.MatchString(image) {
		next.ImagePin = ""
	}
	next.Config = append(json.RawMessage(nil), desired.Config...)
	return next, nil
}
