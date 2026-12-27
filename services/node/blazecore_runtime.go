package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

const blazeChildName = "waylane-blazecore-default"
const blazeExecutable = "/usr/local/bin/blazecore"
const blazeContainerConfig = "/etc/blazecore/config.json"
const blazeContainerSocketDir = "/run/waylane-blazecore"

var blazeDockerID = regexp.MustCompile("^[0-9a-f]{64}$")

type blazeDockerRunner interface {
	Run(context.Context, ...string) (string, error)
}

type blazeChildRuntime struct {
	prepared                bootstrapCache
	runner                  blazeDockerRunner
	stateDir                string
	probe                   func(context.Context, string) error
	managementReady         func(context.Context, string) error
	officialManagementReady func(context.Context, string) error
}

func blazeDriverSupported() bool {
	return runtime.GOOS == "linux" && runtime.GOARCH == "amd64"
}

func newBlazeRuntime(stateDir, socket string) *blazeChildRuntime {
	return &blazeChildRuntime{
		runner: privateDockerRunner{socket: socket}, stateDir: stateDir, probe: blazeProbeSOCKS,
		managementReady: blazeCheckManagement, officialManagementReady: blazeCheckOfficialManagement,
	}
}

func (r *blazeChildRuntime) run(ctx context.Context, limit time.Duration, args ...string) (string, error) {
	work, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	return r.runner.Run(work, args...)
}

type blazeChild struct {
	id, image                           string
	generation                          int
	running                             bool
	archiveOperation, archiveExecutable string
}

func (r *blazeChildRuntime) ownedChild(ctx context.Context) (*blazeChild, error) {
	names, err := r.run(ctx, 5*time.Second, "ps", "-a", "--filter", "name=^/"+blazeChildName+"$", "--format", "{{.Names}}")
	if err != nil {
		return nil, errors.New("BlazeCore child lookup failed")
	}
	if names == "" {
		return nil, nil
	}
	if names != blazeChildName {
		return nil, errors.New("unexpected BlazeCore child lookup result")
	}
	return r.inspectBlazeChild(ctx, blazeChildName)
}

func (r *blazeChildRuntime) inspectBlazeChild(ctx context.Context, name string) (*blazeChild, error) {
	raw, err := r.run(ctx, 5*time.Second, "inspect", "--format",
		`{{.Id}}|{{index .Config.Labels "waylane.core.id"}}|{{index .Config.Labels "waylane.core.generation"}}|{{.Config.Image}}|{{.State.Running}}`, name)
	if err != nil {
		return nil, errors.New("BlazeCore child inspection failed")
	}
	parts := strings.Split(raw, "|")
	if len(parts) != 5 || !blazeDockerID.MatchString(parts[0]) || parts[1] != blazeCoreID || !blazeManagedImage(parts[3]) {
		return nil, errors.New("BlazeCore child ownership not verified")
	}
	generation, e := strconv.Atoi(parts[2])
	if e != nil || generation < 1 || generation > blazeMaxGeneration || (parts[4] != "true" && parts[4] != "false") {
		return nil, errors.New("invalid BlazeCore child metadata")
	}
	child := &blazeChild{id: parts[0], generation: generation, image: parts[3], running: parts[4] == "true"}
	if child.image == blazeArchiveLauncher {
		if err := r.verifyArchiveChildIdentity(ctx, child, name); err != nil {
			return nil, err
		}
	}
	return child, nil
}

func (r *blazeChildRuntime) generationDir(generation int) (string, error) {
	if generation < 1 || generation > blazeMaxGeneration {
		return "", errors.New("invalid BlazeCore runtime generation")
	}
	base, err := blazePrivateDir(r.stateDir)
	if err != nil {
		return "", err
	}
	return filepath.Join(base, fmt.Sprintf("g-%d", generation)), nil
}

func blazePrivateSubdir(path string) error {
	info, err := os.Lstat(path)
	if err != nil || !info.IsDir() || info.Mode().Perm()&0077 != 0 {
		return errors.New("invalid private BlazeCore runtime directory")
	}
	return nil
}

func blazeContainerArgs() []string {
	return []string{"--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", "0:0",
		"--entrypoint", blazeExecutable}
}

func (r *blazeChildRuntime) Start(ctx context.Context, generation int, image string) error {
	if !blazeImageRE.MatchString(image) {
		return errors.New("unsupported legacy BlazeCore image")
	}
	return r.startBlaze(ctx, generation, image, "")
}

func (r *blazeChildRuntime) startBlaze(ctx context.Context, generation int, image, version string) error {
	if !blazeDriverSupported() {
		return errors.New("unsupported BlazeCore platform")
	}
	existing, err := r.ownedChild(ctx)
	if err != nil {
		return err
	}
	if existing != nil {
		return errors.New("BlazeCore child already exists; stop explicitly")
	}
	checked := r.prepared.take(image, version)
	if checked == nil {
		if err = r.pullAndCheckBlazeVersion(ctx, image, version); err != nil {
			return err
		}
	}
	bindings, err := r.createBlazeBootstrap(generation, image, version, checked)
	if err != nil {
		return err
	}
	if checked == nil {
		if err = r.checkBlazeBootstrap(ctx, image, bindings); err != nil {
			return err
		}
	}
	coreProgress(ctx, "starting")
	return r.launchBlaze(ctx, generation, image, bindings)
}

func (r *blazeChildRuntime) pullAndCheckBlazeVersion(ctx context.Context, image, expected string) error {
	if !r.hasBlazeImage(ctx, image) {
		coreProgress(ctx, "pulling")
		if token, _ := ctx.Value(blazeGrantKey{}).(string); token != "" {
			runner, ok := r.runner.(privateDockerRunner)
			if !ok || pullWithGrant(ctx, runner.socket, image, token) != nil {
				return errRegistryPull
			}
		} else if _, err := r.run(ctx, 120*time.Second, "pull", image); err != nil {
			return errors.New("BlazeCore image unavailable")
		}
	}
	coreProgress(ctx, "verifying")
	args := append([]string{"--pull", "never"}, blazeContainerArgs()...)
	flag := "--version"
	if expected != "" {
		flag = "-V"
	}
	out, err := runPreflight(ctx, r.run, append(args, image, flag)...)
	if err != nil || !blazeImageVersionMatches(image, out, expected) {
		return errors.New("BlazeCore image version mismatch")
	}
	return nil
}

type blazeBootstrapBindings struct {
	config string
	run    string
}

func (r *blazeChildRuntime) createBlazeBootstrap(generation int, image, version string, checked *checkedBootstrap) (blazeBootstrapBindings, error) {
	var bindings blazeBootstrapBindings
	base, err := r.generationDir(generation)
	if err != nil {
		return bindings, err
	}
	// A generation directory must be new; never follow or reuse a stale socket.
	if err = os.Mkdir(base, 0700); err != nil {
		return bindings, errors.New("BlazeCore generation directory already exists or unavailable")
	}
	bindings.run = filepath.Join(base, "run")
	if err = os.Mkdir(bindings.run, 0700); err != nil {
		return bindings, err
	}
	if checked != nil {
		bindings.config, err = saveBlazeBootstrap(base, checked.adminToken, checked.config)
	} else {
		bindings.config, err = writeBlazeBootstrap(base, image, version)
	}
	return bindings, err
}

func writeBlazeBootstrap(base, image, version string) (string, error) {
	secret, err := newBlazeSecret()
	if err != nil {
		return "", err
	}
	content, err := blazeBootstrapConfig(image, secret)
	if err == nil && blazeOfficialImageRE.MatchString(image) && taggedRelease(version) {
		content, err = taggedDocument(content)
	}
	if err != nil {
		return "", err
	}
	return saveBlazeBootstrap(base, []byte(secret), content)
}

func saveBlazeBootstrap(base string, secret, content []byte) (string, error) {
	if err := writeBlazePrivate(filepath.Join(base, "admin-token"), secret); err != nil {
		return "", err
	}
	// Mount the directory: replacement config inodes remain visible for reloads.
	configDir := filepath.Join(base, "config")
	if err := os.Mkdir(configDir, 0700); err != nil {
		return "", err
	}
	return "type=bind,source=" + configDir + ",target=/etc/blazecore,readonly",
		writeBlazePrivate(filepath.Join(configDir, "config.json"), content)
}

func (r *blazeChildRuntime) checkBlazeBootstrap(ctx context.Context, image string, bind blazeBootstrapBindings) error {
	args := append([]string{"--pull", "never"}, blazeContainerArgs()...)
	_, err := runPreflight(ctx, r.run, append(args, "--mount", bind.config,
		"--mount", "type=bind,source="+bind.run+",target="+blazeContainerSocketDir+",readonly", image, "check", blazeContainerConfig)...)
	if err != nil {
		return errors.New("BlazeCore native preflight rejected")
	}
	return nil
}

func (r *blazeChildRuntime) launchBlaze(ctx context.Context, generation int, image string, bind blazeBootstrapBindings) (err error) {
	deviceArgs, err := blazeTunDeviceArgs(r.stateDir)
	if err != nil {
		return err
	}
	args := append([]string{"run", "-d", "--pull", "never", "--name", blazeChildName, "--label", "waylane.core.id=" + blazeCoreID,
		"--label", "waylane.core.generation=" + strconv.Itoa(generation), "--restart", "on-failure:3", "--network", "host"}, blazeContainerArgs()...)
	args = append(args, deviceArgs...)
	defer func() {
		if err != nil {
			r.removeFailedBlazeLaunch(generation, image)
		}
	}()
	_, err = r.run(ctx, 25*time.Second, append(args, "--mount", bind.config,
		"--mount", "type=bind,source="+bind.run+",target="+blazeContainerSocketDir, image, "-t", "1", "--no-reload", blazeContainerConfig)...)
	if err != nil {
		return errors.New("BlazeCore container start failed")
	}
	return r.waitBlazeReady(ctx, generation, image)
}

func (r *blazeChildRuntime) removeFailedBlazeLaunch(generation int, image string) {
	cleanup, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	if child, err := r.ownedChild(cleanup); err == nil && child != nil && child.generation == generation && child.image == image {
		_, _ = r.run(cleanup, 10*time.Second, "rm", "-f", child.id)
	}
}

func (r *blazeChildRuntime) waitBlazeReady(ctx context.Context, generation int, image string) error {
	ready, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	ticker := time.NewTicker(150 * time.Millisecond)
	defer ticker.Stop()
	for {
		if r.Healthy(ready, generation, image) == nil {
			return nil
		}
		select {
		case <-ready.Done():
			return errors.New("BlazeCore private SOCKS readiness failed")
		case <-ticker.C:
		}
	}
}

func (r *blazeChildRuntime) Healthy(ctx context.Context, generation int, image string) error {
	child, err := r.ownedChild(ctx)
	if err != nil || child == nil || !child.running || child.generation != generation || child.image != image {
		return errors.New("BlazeCore owned generation is not running")
	}
	base, err := r.generationDir(generation)
	if err != nil {
		return err
	}
	if err = blazePrivateSubdir(base); err != nil {
		return err
	}
	run := filepath.Join(base, "run")
	if err = blazePrivateSubdir(run); err != nil {
		return err
	}
	if err = r.probe(ctx, filepath.Join(run, "proxy.sock")); err != nil {
		return err
	}
	management := r.managementReady
	if blazeOfficialImageRE.MatchString(image) || image == blazeArchiveLauncher {
		management = r.officialManagementReady
	}
	if management == nil {
		return errors.New("BlazeCore management readiness unavailable")
	}
	return management(ctx, base)
}

func (r *blazeChildRuntime) Stop(ctx context.Context) error {
	child, err := r.ownedChild(ctx)
	if err != nil {
		return err
	}
	if child == nil {
		return nil
	}
	if child.running {
		if _, err = r.run(ctx, 20*time.Second, "stop", "-t", "5", child.id); err != nil {
			return err
		}
	}
	if _, err = r.run(ctx, 15*time.Second, "rm", child.id); err != nil {
		return err
	}
	child, err = r.ownedChild(ctx)
	if err != nil || child != nil {
		return errors.New("BlazeCore stop not confirmed")
	}
	return nil
}

func (r *blazeChildRuntime) Stopped(ctx context.Context) error {
	child, err := r.ownedChild(ctx)
	if err != nil || child != nil {
		return errors.New("BlazeCore absence not confirmed")
	}
	return nil
}

func blazeProbeSOCKS(ctx context.Context, path string) error {
	info, err := os.Lstat(path)
	if err != nil || info.Mode()&os.ModeSocket == 0 {
		return errors.New("BlazeCore private socket missing")
	}
	dialer := net.Dialer{Timeout: time.Second}
	conn, err := dialer.DialContext(ctx, "unix", path)
	if err != nil {
		return err
	}
	defer conn.Close()
	if err = conn.SetDeadline(time.Now().Add(time.Second)); err != nil {
		return err
	}
	if _, err = conn.Write([]byte{5, 1, 0}); err != nil {
		return err
	}
	var answer [2]byte
	if _, err = io.ReadFull(conn, answer[:]); err != nil {
		return err
	}
	if answer != [2]byte{5, 0} {
		return errors.New("BlazeCore private SOCKS negotiation failed")
	}
	return nil
}

func blazeCheckManagement(ctx context.Context, base string) error {
	m, err := blazeManagementForGeneration(base)
	if err != nil {
		return err
	}
	return m.checkRuntimeAndAccess(ctx)
}

func (m blazeManagement) checkRuntimeAndAccess(ctx context.Context) error {
	runtime, err := m.Runtime(ctx)
	if err != nil {
		return err
	}
	access, err := m.Access(ctx)
	if err != nil {
		return err
	}
	if runtime.Epoch != access.Epoch {
		return errors.New("BlazeCore runtime epoch changed")
	}
	return nil
}
