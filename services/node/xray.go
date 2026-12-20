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
	Configured         bool            `json:"configured"`
	Generation         int             `json:"generation"`
	AppliedGeneration  int             `json:"applied_generation"`
	Action             string          `json:"action"`
	ImageVersion       string          `json:"image_version"`
	ImagePin           string          `json:"image_pin,omitempty"`
	Region             string          `json:"region"`
	Config             json.RawMessage `json:"config"`
	ManagedInboundTags []string        `json:"managed_inbound_tags,omitempty"`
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

func installXrayTLS(path string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	return writePrivateFile(path, data)
}

// Move native Xray PEM pairs into private files before persisting local state.
// The runtime has no knowledge of the panel catalog or certificate assignments.
func privateXrayConfig(dir string, raw json.RawMessage, write func(string, []byte) error) (json.RawMessage, error) {
	return mapXrayCertificates(raw, func(tag string, cert map[string]any) error {
		if cert["key"] == nil {
			return nil
		}
		return privateXrayPair(dir, tag, cert, write)
	})
}

func mapXrayCertificates(raw json.RawMessage, visit func(string, map[string]any) error) (json.RawMessage, error) {
	if !bytes.Contains(raw, []byte(`"certificates"`)) {
		return raw, nil
	}
	var config map[string]any
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if err := decoder.Decode(&config); err != nil {
		return nil, err
	}
	inbounds, _ := config["inbounds"].([]any)
	for _, value := range inbounds {
		inbound, _ := value.(map[string]any)
		stream, _ := inbound["streamSettings"].(map[string]any)
		settings, _ := stream["tlsSettings"].(map[string]any)
		certificates, _ := settings["certificates"].([]any)
		tag, _ := inbound["tag"].(string)
		for _, item := range certificates {
			cert, _ := item.(map[string]any)
			if err := visit(tag, cert); err != nil {
				return nil, err
			}
		}
	}
	return json.Marshal(config)
}

// Older Agent-managed bindings appeared only in config.json. Restore the
// tag-bound file slots before comparing the full runtime against state.json.
// Never copy listener settings, user lists or arbitrary file paths from disk.
func installedXrayTLS(previous, active json.RawMessage) json.RawMessage {
	if !bytes.Contains(active, []byte(`"certificateFile"`)) {
		return previous
	}
	pairs := make(map[string]any)
	_, err := mapXrayCertificates(active, func(tag string, pair map[string]any) error {
		cert, _ := pair["certificateFile"].(string)
		key, _ := pair["keyFile"].(string)
		hash := sha256.Sum256([]byte(tag))
		if len(pair) == 2 && strings.HasPrefix(cert, xrayReleaseBind+"/") &&
			xrayReleaseTLSPathRE.MatchString(strings.TrimPrefix(cert, xrayReleaseBind+"/")) &&
			strings.HasSuffix(cert, "/"+hex.EncodeToString(hash[:12])+".pem") &&
			key == strings.TrimSuffix(cert, ".pem")+".key" {
			pairs[tag] = []any{pair}
		}
		return nil
	})
	var config map[string]any
	if err != nil || len(pairs) == 0 || json.Unmarshal(previous, &config) != nil {
		return previous
	}
	inbounds, _ := config["inbounds"].([]any)
	for _, item := range inbounds {
		inbound, _ := item.(map[string]any)
		tag, _ := inbound["tag"].(string)
		stream, _ := inbound["streamSettings"].(map[string]any)
		if pairs[tag] == nil || stream["security"] != "tls" {
			continue
		}
		settings, err := configObject(stream, "tlsSettings")
		if err == nil && settings["certificates"] == nil {
			settings["certificates"] = pairs[tag]
		}
	}
	restored, err := json.Marshal(config)
	if err != nil {
		return previous
	}
	return restored
}

func xrayPEM(value any) []byte {
	if text, ok := value.(string); ok {
		return []byte(text)
	}
	lines, _ := value.([]any)
	var pem strings.Builder
	for _, line := range lines {
		text, ok := line.(string)
		if !ok {
			return nil
		}
		pem.WriteString(text)
		pem.WriteByte('\n')
	}
	return []byte(pem.String())
}

func privateXrayPair(dir, tag string, cert map[string]any, write func(string, []byte) error) error {
	certificate, key := xrayPEM(cert["certificate"]), xrayPEM(cert["key"])
	if len(certificate) > 65536 || len(key) > 16384 {
		return errors.New("Xray TLS material too large")
	}
	pair, err := tls.X509KeyPair(certificate, key)
	if err != nil {
		return errors.New("Xray TLS key does not match certificate")
	}
	leaf, err := x509.ParseCertificate(pair.Certificate[0])
	if err != nil || !time.Now().Before(leaf.NotAfter) {
		return errors.New("Xray TLS certificate expired or invalid")
	}
	path, err := privateXrayFile(dir, "certificates")
	if err != nil {
		return err
	}
	fingerprint := sha256.Sum256([]byte(tag))
	digest := sha256.Sum256(append(append(certificate, 0), key...))
	directory := "material-" + hex.EncodeToString(digest[:12])
	name := hex.EncodeToString(fingerprint[:12])
	release := filepath.Join(path, directory)
	if err := write(filepath.Join(release, name+".pem"), certificate); err != nil {
		return err
	}
	if err := write(filepath.Join(release, name+".key"), key); err != nil {
		return err
	}
	base := "/etc/waylane-xray/certificates/" + directory + "/" + name
	cert["certificateFile"], cert["keyFile"] = base+".pem", base+".key"
	delete(cert, "certificate")
	delete(cert, "key")
	return nil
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
	desired.Config, err = privateXrayConfig(dir, desired.Config, installXrayTLS)
	if err != nil {
		return next, err
	}
	configFile, err := privateXrayFile(dir, "config.json")
	if err != nil {
		return next, err
	}
	var materialized json.RawMessage
	if desired.Action == "reconfigure" {
		materialized, err = liveXrayCandidate(configFile, desired.Config, address)
	} else {
		materialized, err = injectXrayControlAPI(desired.Config, address)
	}
	if err != nil {
		return next, err
	}
	if err := checkXrayCandidate(ctx, socket, dir, image, desired, materialized); err != nil {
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
