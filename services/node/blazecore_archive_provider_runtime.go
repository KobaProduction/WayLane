package main

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// Official Google Distroless signed Linux/amd64 manifest. The same pinned
// image was used for the no-network ELF, JSON-v1 and private Unix socket proof.
const blazeArchiveLauncher = "gcr.io/distroless/cc-debian13@sha256:c1d567fe26771fdc8e105374fd74518b8c0b0835854e50002155f8bf0c5b3136"
const blazeArchiveAnonymousDockerConfig = `{"auths":{"gcr.io":{}}}`

var errBlazeArchiveLauncher = errors.New("approved BlazeCore archive launcher unavailable")
var errBlazeArchiveProof = errors.New("BlazeCore archive shadow readiness not confirmed")

// The CLI can prefer DOCKER_AUTH_CONFIG even with --config. Archive provider
// subprocesses use the installed private rootless endpoint and no inherited
// credentials/config/proxy variables. Existing non-archive operations are unchanged.
func (r *blazeChildRuntime) runArchiveDocker(ctx context.Context, timeout time.Duration, stage string, args ...string) (string, error) {
	config := filepath.Join(stage, "docker-config")
	raw, err := readBlazePrivateFile(filepath.Join(config, "config.json"), 1024)
	if r.runner == nil || blazePrivateSubdir(config) != nil || err != nil || string(raw) != blazeArchiveAnonymousDockerConfig {
		return "", errBlazeArchiveLauncher
	}
	argv := append([]string{"--config", config}, args...)
	work, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	if runner, real := r.runner.(privateDockerRunner); real {
		return runner.runAnonymousArchiveDocker(work, argv)
	}
	return r.runner.Run(work, argv...)
}

func (r privateDockerRunner) runAnonymousArchiveDocker(ctx context.Context, args []string) (string, error) {
	if r.socket != "/run/user/1000/docker.sock" {
		return "", errBlazeArchiveLauncher
	}
	path, err := exec.LookPath("docker")
	if err != nil || (path != "/usr/local/bin/docker" && path != "/usr/bin/docker") {
		return "", errBlazeArchiveLauncher
	}
	argv := append([]string{"--host", "unix://" + r.socket}, args...)
	cmd := exec.CommandContext(ctx, path, argv...)
	cmd.Env = []string{"PATH=/usr/local/bin:/usr/bin:/bin", "HOME=/nonexistent"}
	var out archiveDockerOutput
	cmd.Stdout = &out
	if err = cmd.Run(); err != nil {
		return "", errBlazeArchiveLauncher
	}
	return strings.TrimSpace(out.buf.String()), nil
}

type archiveDockerOutput struct{ buf bytes.Buffer }

func (b *archiveDockerOutput) Write(p []byte) (int, error) {
	if len(p) > 4096-b.buf.Len() {
		return 0, errBlazeArchiveLauncher
	}
	return b.buf.Write(p)
}

func blazeArchiveLabelGeneration(generation int) string {
	return "waylane.core.generation=" + strconv.Itoa(generation)
}

func (r *blazeChildRuntime) acquireArchiveLauncher(ctx context.Context, stage string) (string, error) {
	if id, err := r.inspectArchiveLauncher(ctx, stage); err == nil {
		return id, nil
	}
	if _, err := r.runArchiveDocker(ctx, 120*time.Second, stage, "pull", "--platform", "linux/amd64", blazeArchiveLauncher); err != nil {
		return "", errBlazeArchiveLauncher
	}
	return r.inspectArchiveLauncher(ctx, stage)
}

func (r *blazeChildRuntime) inspectArchiveLauncher(ctx context.Context, stage string) (string, error) {
	format := `{{.Os}}|{{.Architecture}}|{{.Id}}|{{join .RepoDigests ","}}`
	out, err := r.runArchiveDocker(ctx, 5*time.Second, stage, "image", "inspect", "--format", format, blazeArchiveLauncher)
	cols := strings.Split(out, "|")
	if err != nil || len(cols) != 4 || cols[0] != "linux" || cols[1] != "amd64" || !blazeArchiveDigestRE.MatchString(cols[2]) {
		return "", errBlazeArchiveLauncher
	}
	for _, ref := range strings.Split(cols[3], ",") {
		if ref == blazeArchiveLauncher {
			return cols[2], nil
		}
	}
	return "", errBlazeArchiveLauncher
}

func (p blazeArchivePrepared) containerArgs(runDir string) []string {
	return append(blazeContainerArgs(), "--pull", "never", "--platform", "linux/amd64", "--no-healthcheck",
		"--mount", "type=bind,source="+p.Executable+",target="+blazeExecutable+",readonly",
		"--mount", "type=bind,source="+filepath.Join(p.Directory, "config")+",target=/etc/blazecore,readonly",
		"--mount", "type=bind,source="+runDir+",target="+blazeContainerSocketDir)
}

func (r *blazeChildRuntime) checkArchiveConfiguration(ctx context.Context, p blazeArchivePrepared, name string) error {
	if filepath.Base(name) != name {
		return errBlazeArchiveStage
	}
	binds := p.containerArgs(filepath.Join(p.Directory, "run"))
	binds[len(binds)-1] += ",readonly"
	args := append([]string{"run", "--rm", "--network", "none"}, binds...)
	_, err := r.runArchiveDocker(ctx, 30*time.Second, p.Directory, append(args, blazeArchiveLauncher, "check", "/etc/blazecore/"+name)...)
	if err != nil {
		return errBlazeArchiveStage
	}
	return nil
}

func (r *blazeChildRuntime) checkArchiveCandidateBytes(ctx context.Context, p blazeArchivePrepared, raw []byte) error {
	temp, err := os.CreateTemp(filepath.Join(p.Directory, "config"), ".candidate-")
	if err != nil {
		return errBlazeArchiveStage
	}
	defer os.Remove(temp.Name())
	if _, err = temp.Write(raw); err != nil {
		_ = temp.Close()
		return errBlazeArchiveStage
	}
	if err = temp.Close(); err != nil {
		return errBlazeArchiveStage
	}
	return r.checkArchiveConfiguration(ctx, p, filepath.Base(temp.Name()))
}

func writeArchiveShadowDirectory(p blazeArchivePrepared) (string, error) {
	proof := filepath.Join(p.Directory, "proof")
	if os.Mkdir(proof, 0700) != nil || os.Mkdir(filepath.Join(proof, "run"), 0700) != nil {
		return "", errBlazeArchiveProof
	}
	secret, err := readBlazePrivateFile(filepath.Join(p.Directory, "admin-token"), 64)
	if err != nil || !blazeSecretRE.Match(secret) || writeBlazePrivate(filepath.Join(proof, "admin-token"), secret) != nil {
		return "", errBlazeArchiveProof
	}
	return proof, nil
}

func (r *blazeChildRuntime) proveArchiveShadow(ctx context.Context, p blazeArchivePrepared) (version string, err error) {
	if err = r.checkArchiveConfiguration(ctx, p, "config.json"); err != nil {
		return "", err
	}
	proof, err := writeArchiveShadowDirectory(p)
	if err != nil {
		return "", err
	}
	name := "waylane-blaze-prep-" + filepath.Base(p.Directory)
	// Do not clean up an object that existed before this invocation.
	if id, _, lookupErr := r.inspectArchiveShadow(ctx, p, name); lookupErr != nil || id != "" {
		return "", errBlazeArchiveCleanup
	}
	defer func() {
		if !r.discardArchiveShadow(p, name) {
			version, err = "", errBlazeArchiveCleanup
		} else if os.RemoveAll(proof) != nil && err == nil {
			version, err = "", errBlazeArchiveStage
		}
	}()
	if err = r.startArchiveShadow(ctx, p, name, filepath.Join(proof, "run")); err != nil {
		return "", err
	}
	return r.waitArchiveShadow(ctx, p, name, proof)
}

func (r *blazeChildRuntime) startArchiveShadow(ctx context.Context, p blazeArchivePrepared, name, run string) error {
	args := []string{"run", "-d", "--name", name, "--network", "none", "--label", "waylane.core.id=" + blazeCoreID,
		"--label", "waylane.core.archive-stage=" + filepath.Base(p.Directory), "--label", blazeArchiveLabelGeneration(p.Release.Generation)}
	args = append(args, p.containerArgs(run)...)
	_, err := r.runArchiveDocker(ctx, 25*time.Second, p.Directory, append(args, blazeArchiveLauncher, "-t", "1", "--no-reload", blazeContainerConfig)...)
	if err != nil {
		return errBlazeArchiveProof
	}
	return nil
}

func (r *blazeChildRuntime) inspectArchiveShadow(ctx context.Context, p blazeArchivePrepared, name string) (string, bool, error) {
	out, err := r.runArchiveDocker(ctx, 5*time.Second, p.Directory, "ps", "-a", "--filter", "name=^/"+name+"$", "--format", "{{.Names}}")
	if err != nil || (out != "" && out != name) {
		return "", false, errBlazeArchiveProof
	}
	if out == "" {
		return "", false, nil
	}
	format := `{{.Id}}|{{.Image}}|{{.Config.Image}}|{{index .Config.Labels "waylane.core.id"}}|{{index .Config.Labels "waylane.core.archive-stage"}}|{{index .Config.Labels "waylane.core.generation"}}|{{.State.Running}}`
	out, err = r.runArchiveDocker(ctx, 5*time.Second, p.Directory, "inspect", "--format", format, name)
	fields := strings.Split(out, "|")
	if err != nil || len(fields) != 7 || !blazeDockerID.MatchString(fields[0]) ||
		fields[1] != p.LauncherImageID || fields[2] != blazeArchiveLauncher || fields[3] != blazeCoreID ||
		fields[4] != filepath.Base(p.Directory) || "waylane.core.generation="+fields[5] != blazeArchiveLabelGeneration(p.Release.Generation) ||
		(fields[6] != "true" && fields[6] != "false") {
		return "", false, errBlazeArchiveProof
	}
	return fields[0], fields[6] == "true", nil
}

func (r *blazeChildRuntime) waitArchiveShadow(ctx context.Context, p blazeArchivePrepared, name, proof string) (string, error) {
	work, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	tick := time.NewTicker(150 * time.Millisecond)
	defer tick.Stop()
	for {
		id, running, err := r.inspectArchiveShadow(work, p, name)
		if err == nil && running && r.archiveShadowPrivateReady(work, proof) {
			return r.archiveObservedVersion(work, p, id)
		}
		select {
		case <-work.Done():
			return "", errBlazeArchiveProof
		case <-tick.C:
		}
	}
}

func (r *blazeChildRuntime) archiveShadowPrivateReady(ctx context.Context, proof string) bool {
	return r.probe != nil && r.officialManagementReady != nil &&
		r.probe(ctx, filepath.Join(proof, "run", "proxy.sock")) == nil &&
		r.officialManagementReady(ctx, proof) == nil
}

func (r *blazeChildRuntime) archiveObservedVersion(ctx context.Context, p blazeArchivePrepared, id string) (string, error) {
	if !blazeDockerID.MatchString(id) {
		return "", errBlazeArchiveProof
	}
	out, err := r.runArchiveDocker(ctx, 8*time.Second, p.Directory, "exec", id, blazeExecutable, "-V")
	if err != nil || out != "BlazeCore "+p.Release.Version {
		return "", errBlazeArchiveProof
	}
	return strings.TrimPrefix(out, "BlazeCore "), nil
}

func (r *blazeChildRuntime) discardArchiveShadow(p blazeArchivePrepared, name string) bool {
	cleanup, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	id, _, err := r.inspectArchiveShadow(cleanup, p, name)
	if err != nil {
		return false
	}
	if id == "" {
		return true
	}
	if _, err = r.runArchiveDocker(cleanup, 10*time.Second, p.Directory, "rm", "-f", id); err != nil {
		return false
	}
	remaining, _, err := r.inspectArchiveShadow(cleanup, p, name)
	return err == nil && remaining == ""
}
