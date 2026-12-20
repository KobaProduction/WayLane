package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

const xrayReleaseBin = "/usr/local/bin/xray"
const xrayReleaseConfig = "/usr/local/etc/xray/config.json"
const xrayReleaseBind = "/etc/waylane-xray"
const xrayReleaseLabel = "waylane.core.release.operation"
const xrayReleaseGenerationLabel = "waylane.core.release.generation"
const xrayReleaseAnonymous = `{"auths":{"ghcr.io":{}}}`

var errXrayNoCutover = errors.New("Xray release did not call an old-runtime stop")
var errXrayReleaseRuntime = errors.New("Xray release runtime evidence unavailable")
var xrayReleaseTLSPathRE = regexp.MustCompile(`^certificates/material-[0-9a-f]{24}/[0-9a-f]{24}[.](key|pem)$`)

type xrayReleaseRuntime struct {
	command blazeDockerRunner // fixture only
	dir     string
	socket  string
}

type xrayReleaseChild struct {
	ID         string
	ImageID    string
	Reference  string
	StartedAt  string
	Operation  string
	Generation int
	Running    bool
}

func (r xrayReleaseRuntime) docker(ctx context.Context, timeout time.Duration, args ...string) (string, error) {
	work, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	if r.command != nil {
		return r.command.Run(work, args...)
	}
	if r.socket != "/run/user/1000/docker.sock" {
		return "", errXrayReleaseRuntime
	}
	config, err := r.anonymousConfig()
	if err != nil {
		return "", err
	}
	binary, err := exec.LookPath("docker")
	if err != nil || (binary != "/usr/local/bin/docker" && binary != "/usr/bin/docker") {
		return "", errXrayReleaseRuntime
	}
	argv := append([]string{"--host", "unix://" + r.socket, "--config", config}, args...)
	cmd := exec.CommandContext(work, binary, argv...)
	// --config alone does not override DOCKER_AUTH_CONFIG.
	cmd.Env = []string{"PATH=/usr/local/bin:/usr/bin:/bin", "HOME=/nonexistent"}
	var output archiveDockerOutput
	cmd.Stdout = &output
	if err = cmd.Run(); err != nil {
		return "", errXrayReleaseRuntime
	}
	return strings.TrimSpace(output.buf.String()), nil
}

func (r xrayReleaseRuntime) anonymousConfig() (string, error) {
	base, err := privateXrayFile(r.dir, "official-release-docker")
	if err != nil || blazePrivateSubdir(filepath.Dir(base)) != nil {
		return "", errXrayReleaseRuntime
	}
	if err = os.Mkdir(base, 0700); err != nil && !errors.Is(err, os.ErrExist) {
		return "", errXrayReleaseRuntime
	}
	if blazePrivateSubdir(base) != nil {
		return "", errXrayReleaseRuntime
	}
	path := filepath.Join(base, "config.json")
	if _, err = os.Lstat(path); errors.Is(err, os.ErrNotExist) {
		if writeBlazePrivate(path, []byte(xrayReleaseAnonymous)) != nil {
			return "", errXrayReleaseRuntime
		}
	}
	raw, err := readBlazePrivateFile(path, 1024)
	if err != nil || string(raw) != xrayReleaseAnonymous {
		return "", errXrayReleaseRuntime
	}
	return base, nil
}

func (r xrayReleaseRuntime) inspectImage(ctx context.Context, reference string) (string, []string, error) {
	const fmtStr = `{{.Os}}|{{.Architecture}}|{{.Id}}|{{join .RepoDigests ","}}`
	out, err := r.docker(ctx, 6*time.Second, "image", "inspect", "--format", fmtStr, reference)
	parts := strings.Split(out, "|")
	if err != nil || len(parts) != 4 || parts[0] != "linux" || parts[1] != "amd64" ||
		!blazeArchiveDigestRE.MatchString(parts[2]) {
		return "", nil, errXrayReleaseRuntime
	}
	return parts[2], strings.Split(parts[3], ","), nil
}

func (r xrayReleaseRuntime) imageID(ctx context.Context, image string) (string, error) {
	id, digests, err := r.inspectImage(ctx, image)
	if err != nil {
		return "", err
	}
	for _, registered := range digests {
		if registered == image {
			return id, nil
		}
	}
	return "", errXrayReleaseRuntime
}

// Observe the immutable official namespace of the actual daemon image ID,
// never what a mutable version tag might point to now. The legacy container
// reference itself is retained separately for exact rollback ownership.
func (r xrayReleaseRuntime) runtimeDigest(ctx context.Context, c *xrayReleaseChild) (string, error) {
	id, digests, err := r.inspectImage(ctx, c.ImageID)
	if err != nil || id != c.ImageID {
		return "", errXrayReleaseRuntime
	}
	if xrayReleaseImageRE.MatchString(c.Reference) {
		for _, pin := range digests {
			if pin == c.Reference {
				return pin, nil
			}
		}
		return "", errXrayReleaseRuntime
	}
	return uniqueOfficialXrayPin(digests)
}

func uniqueOfficialXrayPin(digests []string) (string, error) {
	var exact string
	for _, pin := range digests {
		if !xrayReleaseImageRE.MatchString(pin) {
			continue
		}
		if exact != "" && exact != pin {
			return "", errXrayReleaseRuntime
		}
		exact = pin
	}
	if exact == "" {
		return "", errXrayReleaseRuntime
	}
	return exact, nil
}

func (r xrayReleaseRuntime) stageImage(ctx context.Context, artifact xrayReleaseArtifact) (string, error) {
	if !artifact.valid() {
		return "", errXrayReleaseRuntime
	}
	return r.stagePinned(ctx, artifact.Image)
}

func (r xrayReleaseRuntime) stagePinned(ctx context.Context, image string) (string, error) {
	if !xrayReleaseImageRE.MatchString(image) {
		return "", errXrayReleaseRuntime
	}
	id, err := r.imageID(ctx, image)
	if err == nil {
		return id, nil
	}
	coreProgress(ctx, "pulling")
	if _, err = r.docker(ctx, 120*time.Second, "pull", "--platform", "linux/amd64", image); err != nil {
		return "", err
	}
	coreProgress(ctx, "verifying")
	return r.imageID(ctx, image)
}

func xrayReleaseNativeVersion(output string) string {
	line, _, _ := strings.Cut(output, "\n")
	fields := strings.Fields(line)
	if len(fields) < 2 || fields[0] != "Xray" || !validXrayReleaseVersion(fields[1]) {
		return ""
	}
	return fields[1]
}

func (r xrayReleaseRuntime) preflight(ctx context.Context, artifact xrayReleaseArtifact, id string) error {
	actual, err := r.imageID(ctx, artifact.Image)
	if err != nil || id != actual {
		return errXrayReleaseRuntime
	}
	response, err := runPreflight(ctx, r.docker, append(xrayReleaseFlags(), artifact.Image, "version")...)
	if err != nil || xrayReleaseNativeVersion(response) != artifact.Version {
		return errXrayReleaseRuntime
	}
	return r.testInstalledXrayConfig(ctx, artifact)
}

func xrayReleaseFlags() []string {
	return []string{"--pull", "never", "--platform", "linux/amd64", "--read-only", "--cap-drop", "ALL",
		"--security-opt", "no-new-privileges", "--user", "0:0", "--entrypoint", xrayReleaseBin,
		"--tmpfs", xrayControlTmpfs, "--tmpfs", "/var/log/xray:rw,nosuid,nodev,noexec,size=8m,mode=0700"}
}

func (r xrayReleaseRuntime) configMounts() ([]string, error) {
	path, err := privateXrayFile(r.dir, "config.json")
	if err != nil || blazePrivateSubdir(filepath.Dir(path)) != nil {
		return nil, errXrayReleaseRuntime
	}
	return []string{"--mount", "type=bind,source=" + path + ",target=" + xrayReleaseConfig + ",readonly",
		"--mount", "type=bind,source=" + filepath.Dir(path) + ",target=" + xrayReleaseBind + ",readonly"}, nil
}

func (r xrayReleaseRuntime) testInstalledXrayConfig(ctx context.Context, artifact xrayReleaseArtifact) error {
	mounts, err := r.configMounts()
	if err != nil {
		return err
	}
	args := append(xrayReleaseFlags(), mounts...)
	_, err = runPreflight(ctx, r.docker, append(args, artifact.Image, "run", "-test", "-config", xrayReleaseConfig)...)
	return err
}

func (r xrayReleaseRuntime) inspect(ctx context.Context, name string) (*xrayReleaseChild, error) {
	names, err := r.docker(ctx, 5*time.Second, "ps", "-a", "--filter", "name=^/"+name+"$", "--format", "{{.Names}}")
	if err != nil || (names != "" && names != name) {
		return nil, errXrayReleaseRuntime
	}
	if names == "" {
		return nil, nil
	}
	return r.inspectExact(ctx, name)
}

func (r xrayReleaseRuntime) inspectExact(ctx context.Context, name string) (*xrayReleaseChild, error) {
	const fmtStr = `{{.Id}}|{{.Image}}|{{.Config.Image}}|{{.State.Running}}|{{.State.StartedAt}}|{{index .Config.Labels "waylane.core.release.operation"}}|{{index .Config.Labels "waylane.core.release.generation"}}|{{range .Mounts}}{{if eq .Destination "/usr/local/etc/xray/config.json"}}{{.Source}}|{{.RW}}|{{end}}{{end}}{{range .Mounts}}{{if eq .Destination "/etc/waylane-xray"}}{{.Source}}|{{.RW}}{{end}}{{end}}`
	out, err := r.docker(ctx, 5*time.Second, "container", "inspect", "--format", fmtStr, name)
	p := strings.Split(out, "|")
	cfg, pathErr := privateXrayFile(r.dir, "config.json")
	if err != nil || pathErr != nil || len(p) != 11 || !blazeDockerID.MatchString(p[0]) ||
		!blazeArchiveDigestRE.MatchString(p[1]) || p[7] != cfg || p[8] != "false" ||
		p[9] != filepath.Dir(cfg) || p[10] != "false" || (p[3] != "true" && p[3] != "false") {
		return nil, errXrayReleaseRuntime
	}
	generation, _ := strconv.Atoi(p[6])
	return &xrayReleaseChild{ID: p[0], ImageID: p[1], Reference: p[2], Running: p[3] == "true", StartedAt: p[4], Operation: p[5], Generation: generation}, nil
}

func (r xrayReleaseRuntime) capture(ctx context.Context, state xrayLocalState) (xrayReleaseObservation, error) {
	var out xrayReleaseObservation
	if state.Generation < 1 || state.Status != "running" || validXrayConfig(state.Config) != nil {
		return out, errXrayReleaseRuntime
	}
	ref, err := state.imageForVersion(state.ImageVersion)
	if err != nil {
		return out, err
	}
	child, err := r.inspect(ctx, xrayChildName)
	if err != nil || child == nil || !child.Running || child.Reference != ref {
		return out, errXrayReleaseRuntime
	}
	return r.observe(ctx, child, state)
}

func (r xrayReleaseRuntime) observe(ctx context.Context, c *xrayReleaseChild, state xrayLocalState) (xrayReleaseObservation, error) {
	var out xrayReleaseObservation
	profile, err := r.profileHash()
	if err != nil {
		return out, err
	}
	pin, err := r.runtimeDigest(ctx, c)
	if err != nil {
		return out, err
	}
	output, err := r.docker(ctx, 8*time.Second, "exec", c.ID, xrayReleaseBin, "version")
	version := xrayReleaseNativeVersion(output)
	if err != nil || version != state.ImageVersion {
		return out, errXrayReleaseRuntime
	}
	if err = r.privateReady(ctx, c.ID); err != nil {
		return out, err
	}
	return xrayReleaseObservation{ChildID: c.ID, ImageID: c.ImageID, Reference: c.Reference, DigestPin: pin, StartedAt: c.StartedAt,
		Version: version, Generation: state.Generation, ConfigHash: hashBlazeReplacementBytes(state.Config), ProfileHash: profile}, nil
}

func (r xrayReleaseRuntime) privateReady(ctx context.Context, id string) error {
	addr, err := runtimeXrayControlAddress(r.dir)
	if err != nil || addr != xrayControlSocket {
		return errXrayReleaseRuntime
	}
	_, err = r.docker(ctx, 8*time.Second, "exec", id, xrayReleaseBin, "api", "statsquery", "-s", xrayControlTarget(addr),
		"-pattern", "__waylane_release_readiness_no_counters__", "-reset=false")
	return err
}

func (r xrayReleaseRuntime) profileHash() (string, error) {
	path, err := privateXrayFile(r.dir, "config.json")
	if err != nil || blazePrivateSubdir(filepath.Dir(path)) != nil {
		return "", errXrayReleaseRuntime
	}
	raw, err := readBlazePrivateFile(path, 512000)
	if err != nil || validXrayConfig(raw) != nil {
		return "", errXrayReleaseRuntime
	}
	var obj any
	if json.Unmarshal(raw, &obj) != nil {
		return "", errXrayReleaseRuntime
	}
	paths := map[string]bool{}
	if !xrayReleaseTLSRefs(obj, paths) || len(paths) > 128 {
		return "", errXrayReleaseRuntime
	}
	return hashXrayProfile(filepath.Dir(path), raw, paths)
}

func xrayReleaseTLSRefs(value any, paths map[string]bool) bool {
	switch v := value.(type) {
	case map[string]any:
		for key, child := range v {
			if key == "certificateFile" || key == "keyFile" {
				name, _ := child.(string)
				relative, ok := strings.CutPrefix(name, xrayReleaseBind+"/")
				if !ok || !xrayReleaseTLSPathRE.MatchString(relative) {
					return false
				}
				paths[relative] = true
			} else if !xrayReleaseTLSRefs(child, paths) {
				return false
			}
		}
	case []any:
		for _, n := range v {
			if !xrayReleaseTLSRefs(n, paths) {
				return false
			}
		}
	}
	return true
}

func hashXrayProfile(base string, raw []byte, paths map[string]bool) (string, error) {
	names := make([]string, 0, len(paths))
	for name := range paths {
		names = append(names, name)
	}
	sort.Strings(names)
	digest := sha256.New()
	digest.Write(raw)
	for _, name := range names {
		path := filepath.Join(base, filepath.FromSlash(name))
		dir := filepath.Dir(path)
		if blazePrivateSubdir(dir) != nil || blazePrivateSubdir(filepath.Dir(dir)) != nil {
			return "", errXrayReleaseRuntime
		}
		data, err := readBlazePrivateFile(path, 65536)
		if err != nil {
			return "", errXrayReleaseRuntime
		}
		digest.Write([]byte(name))
		sum := sha256.Sum256(data)
		digest.Write(sum[:])
	}
	return hex.EncodeToString(digest.Sum(nil)), nil
}

func xrayRetainedName(operation string) string {
	return xrayChildName + "-release-old-" + operation
}

func (r xrayReleaseRuntime) activate(session context.Context, j xrayReleaseJournal, p xrayReleasePermit) (xrayReleaseObservation, error) {
	var zero xrayReleaseObservation
	if err := r.stopExactPrior(session, j, p); err != nil {
		return zero, err
	}
	work, cancel := context.WithTimeout(context.WithoutCancel(session), 70*time.Second)
	defer cancel()
	if err := r.retainPrior(work, j); err != nil {
		return zero, err
	}
	if err := r.runCandidate(work, j); err != nil {
		return zero, err
	}
	return r.waitCandidate(work, j)
}

func (r xrayReleaseRuntime) stopExactPrior(ctx context.Context, j xrayReleaseJournal, p xrayReleasePermit) error {
	if !p.current() {
		return errXrayNoCutover
	}
	proof, done := p.proofContext()
	before, err := r.capture(proof, *j.Previous)
	retained, retErr := r.inspect(proof, xrayRetainedName(j.Request.OperationID))
	done()
	if err != nil || retErr != nil || retained != nil || before != j.Prior || !p.current() {
		return errXrayNoCutover
	}
	stop, finish := p.proofContext()
	defer finish()
	if stop.Err() != nil {
		return errXrayNoCutover
	}
	_, err = r.docker(stop, 15*time.Second, "stop", "-t", "5", j.Prior.ChildID)
	return err
}

func (r xrayReleaseRuntime) retainPrior(ctx context.Context, j xrayReleaseJournal) error {
	old, err := r.inspect(ctx, xrayChildName)
	if err != nil || old == nil || old.ID != j.Prior.ChildID || old.ImageID != j.Prior.ImageID || old.Running {
		return errXrayReleaseRuntime
	}
	_, err = r.docker(ctx, 8*time.Second, "rename", old.ID, xrayRetainedName(j.Request.OperationID))
	return err
}

func (r xrayReleaseRuntime) runCandidate(ctx context.Context, j xrayReleaseJournal) error {
	coreProgress(ctx, "starting")
	args := append([]string{"run", "-d", "--name", xrayChildName, "--network", "host", "--restart", "on-failure:3",
		"--label", xrayReleaseLabel + "=" + j.Request.OperationID,
		"--label", xrayReleaseGenerationLabel + "=" + strconv.Itoa(j.Request.TargetGeneration)}, xrayReleaseFlags()...)
	mounts, err := r.configMounts()
	if err != nil {
		return err
	}
	args = append(args, mounts...)
	_, err = r.docker(ctx, 25*time.Second, append(args, j.Request.Artifact.Image, "run", "-config", xrayReleaseConfig)...)
	return err
}

func (r xrayReleaseRuntime) waitCandidate(ctx context.Context, j xrayReleaseJournal) (xrayReleaseObservation, error) {
	work, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	tick := time.NewTicker(200 * time.Millisecond)
	defer tick.Stop()
	for {
		c, e := r.inspect(work, xrayChildName)
		if e == nil && c != nil && c.Running && exactXrayCandidate(c, j) {
			if probe, err := r.observe(work, c, nextXrayReleaseState(j)); err == nil &&
				probe.ProfileHash == j.Prior.ProfileHash && probe.ConfigHash == j.Prior.ConfigHash {
				return probe, nil
			}
		}
		select {
		case <-work.Done():
			return xrayReleaseObservation{}, errXrayReleaseRuntime
		case <-tick.C:
		}
	}
}

func exactXrayCandidate(c *xrayReleaseChild, j xrayReleaseJournal) bool {
	return c.Operation == j.Request.OperationID && c.Generation == j.Request.TargetGeneration &&
		c.Reference == j.Request.Artifact.Image &&
		c.ImageID == j.CandidateID && c.ID != j.Prior.ChildID
}

func (r xrayReleaseRuntime) rollback(ctx context.Context, j xrayReleaseJournal) (xrayReleaseObservation, error) {
	var zero xrayReleaseObservation
	if profile, err := r.profileHash(); err != nil || profile != j.Prior.ProfileHash {
		return zero, errXrayReleaseRuntime
	}
	if err := r.removeOnlyCandidate(ctx, j); err != nil {
		return zero, err
	}
	if err := r.restoreOnlyPrior(ctx, j); err != nil {
		return zero, err
	}
	return r.confirmRestoredPrior(ctx, j)
}

func (r xrayReleaseRuntime) removeOnlyCandidate(ctx context.Context, j xrayReleaseJournal) error {
	c, err := r.inspect(ctx, xrayChildName)
	if err != nil || c == nil {
		return err
	}
	if c.ID == j.Prior.ChildID && c.ImageID == j.Prior.ImageID {
		return nil
	}
	if !exactXrayCandidate(c, j) {
		return errXrayReleaseRuntime
	}
	// Preserve a potentially healthy candidate if the retained prior can no
	// longer be proven restorable. Recheck ownership again when restoring.
	old, err := r.inspect(ctx, xrayRetainedName(j.Request.OperationID))
	if err != nil || !isXrayPriorChild(old, j) || old.Running || old.StartedAt != j.Prior.StartedAt {
		return errXrayReleaseRuntime
	}
	_, err = r.docker(ctx, 15*time.Second, "rm", "-f", c.ID)
	return err
}

func (r xrayReleaseRuntime) restoreOnlyPrior(ctx context.Context, j xrayReleaseJournal) error {
	prior, err := r.inspect(ctx, xrayChildName)
	if err != nil {
		return err
	}
	if prior == nil {
		prior, err = r.inspect(ctx, xrayRetainedName(j.Request.OperationID))
		if err != nil || !isXrayPriorChild(prior, j) || prior.Running {
			return errXrayReleaseRuntime
		}
		if _, err = r.docker(ctx, 8*time.Second, "rename", prior.ID, xrayChildName); err != nil {
			return err
		}
	}
	if !isXrayPriorChild(prior, j) {
		return errXrayReleaseRuntime
	}
	if prior.Running {
		return nil
	}
	_, err = r.docker(ctx, 15*time.Second, "start", prior.ID)
	return err
}

func isXrayPriorChild(c *xrayReleaseChild, j xrayReleaseJournal) bool {
	return c != nil && c.ID == j.Prior.ChildID && c.ImageID == j.Prior.ImageID && c.Reference == j.Prior.Reference
}

func (r xrayReleaseRuntime) confirmRestoredPrior(ctx context.Context, j xrayReleaseJournal) (xrayReleaseObservation, error) {
	work, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	tick := time.NewTicker(200 * time.Millisecond)
	defer tick.Stop()
	for {
		old, err := r.capture(work, *j.Previous)
		if err == nil && sameXrayPrior(j.Prior, old) {
			return old, nil
		}
		select {
		case <-work.Done():
			return xrayReleaseObservation{}, errXrayReleaseRuntime
		case <-tick.C:
		}
	}
}
