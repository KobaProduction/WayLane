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
	runner          blazeDockerRunner
	stateDir        string
	probe           func(context.Context, string) error
	managementReady func(context.Context, string) error
}

func blazeDriverSupported() bool {
	return runtime.GOOS == "linux" && runtime.GOARCH == "amd64"
}

func newBlazeRuntime(stateDir, socket string) *blazeChildRuntime {
	return &blazeChildRuntime{runner: privateDockerRunner{socket: socket}, stateDir: stateDir, probe: blazeProbeSOCKS, managementReady: blazeCheckManagement}
}

func (r *blazeChildRuntime) run(ctx context.Context, limit time.Duration, args ...string) (string, error) {
	work, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	return r.runner.Run(work, args...)
}

type blazeChild struct {
	id, image  string
	generation int
	running    bool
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
	raw, err := r.run(ctx, 5*time.Second, "inspect", "--format",
		`{{.Id}}|{{index .Config.Labels "waylane.core.id"}}|{{index .Config.Labels "waylane.core.generation"}}|{{.Config.Image}}|{{.State.Running}}`, blazeChildName)
	if err != nil {
		return nil, errors.New("BlazeCore child inspection failed")
	}
	parts := strings.Split(raw, "|")
	if len(parts) != 5 || !blazeDockerID.MatchString(parts[0]) || parts[1] != blazeCoreID || !blazeImageRE.MatchString(parts[3]) {
		return nil, errors.New("BlazeCore child ownership not verified")
	}
	generation, e := strconv.Atoi(parts[2])
	if e != nil || generation < 1 || generation > blazeMaxGeneration || (parts[4] != "true" && parts[4] != "false") {
		return nil, errors.New("invalid BlazeCore child metadata")
	}
	return &blazeChild{id: parts[0], generation: generation, image: parts[3], running: parts[4] == "true"}, nil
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

func (r *blazeChildRuntime) Start(ctx context.Context, generation int, image string) (err error) {
	if !blazeDriverSupported() || !blazeImageRE.MatchString(image) {
		return errors.New("unsupported BlazeCore platform or image")
	}
	existing, err := r.ownedChild(ctx)
	if err != nil {
		return err
	}
	if existing != nil {
		return errors.New("BlazeCore child already exists; stop explicitly")
	}
	if _, err = r.run(ctx, 120*time.Second, "pull", image); err != nil {
		return errors.New("BlazeCore image unavailable")
	}
	args := append([]string{"run", "--rm", "--network", "none"}, blazeContainerArgs()...)
	out, err := r.run(ctx, 20*time.Second, append(args, image, "--version")...)
	if err != nil || strings.SplitN(out, "\n", 2)[0] != blazeVersionForImage(image) {
		return errors.New("BlazeCore image version mismatch")
	}
	base, err := r.generationDir(generation)
	if err != nil {
		return err
	}
	// A generation directory must be new; never follow or reuse a stale socket.
	if err = os.Mkdir(base, 0700); err != nil {
		return errors.New("BlazeCore generation directory already exists or unavailable")
	}
	rundir := filepath.Join(base, "run")
	if err = os.Mkdir(rundir, 0700); err != nil {
		return err
	}
	// For Stable 0.1.3 mount the directory, not an individual inode: an
	// atomic config replacement must remain visible for future API reloads.
	config := filepath.Join(base, "config.json")
	content := []byte(blazeConfigJSON)
	mountConfig := "type=bind,source=" + config + ",target=" + blazeContainerConfig + ",readonly"
	if image == blazeStableImage {
		secret, e := newBlazeSecret()
		if e != nil {
			return e
		}
		if err = writeBlazePrivate(filepath.Join(base, "admin-token"), []byte(secret)); err != nil {
			return err
		}
		content, err = blazeManagedConfig(blazeContainerSocketDir, secret)
		if err != nil {
			return err
		}
		configDir := filepath.Join(base, "config")
		if err = os.Mkdir(configDir, 0700); err != nil {
			return err
		}
		config = filepath.Join(configDir, "config.json")
		mountConfig = "type=bind,source=" + configDir + ",target=/etc/blazecore,readonly"
	}
	if err = writeBlazePrivate(config, content); err != nil {
		return err
	}
	args = append([]string{"run", "--rm", "--network", "none"}, blazeContainerArgs()...)
	if _, err = r.run(ctx, 30*time.Second, append(args, "--mount", mountConfig, "--mount", "type=bind,source="+rundir+",target="+blazeContainerSocketDir+",readonly", image, "check", blazeContainerConfig)...); err != nil {
		return errors.New("BlazeCore native preflight rejected")
	}
	args = append([]string{"run", "-d", "--name", blazeChildName, "--label", "waylane.core.id=" + blazeCoreID,
		"--label", "waylane.core.generation=" + strconv.Itoa(generation), "--restart", "on-failure:3", "--network", "host"}, blazeContainerArgs()...)
	defer func() {
		if err != nil {
			cleanup, cancel := context.WithTimeout(context.Background(), 12*time.Second)
			defer cancel()
			if child, readErr := r.ownedChild(cleanup); readErr == nil && child != nil && child.generation == generation && child.image == image {
				_, _ = r.run(cleanup, 10*time.Second, "rm", "-f", child.id)
			}
		}
	}()
	_, err = r.run(ctx, 25*time.Second, append(args, "--mount", mountConfig,
		"--mount", "type=bind,source="+rundir+",target="+blazeContainerSocketDir, image, "-t", "1", "--no-reload", blazeContainerConfig)...)
	if err != nil {
		return errors.New("BlazeCore container start failed")
	}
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
	if image == blazeStableImage {
		if r.managementReady == nil {
			return errors.New("BlazeCore management readiness unavailable")
		}
		return r.managementReady(ctx, base)
	}
	return nil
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
