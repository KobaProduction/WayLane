package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"
)

const corePrepareCapability = "core.prepare.v1"
const corePrepareConfigCapability = "core.prepare-config.v1"

type prepareArtifact struct {
	Profile map[string]any  `json:"profile,omitempty"`
	Config  json.RawMessage `json:"config,omitempty"`
	Image   string          `json:"image"`
	Version string          `json:"version"`
	Token   string          `json:"registry_token,omitempty"`
}

// Only the checked bootstrap belongs to the current WSS session. Never cache registry grants.
type checkedBootstrap struct {
	image, version     string
	config, adminToken []byte
}
type bootstrapCache struct {
	current atomic.Pointer[checkedBootstrap]
}

func (c *bootstrapCache) remember(a prepareArtifact, config, adminToken []byte) {
	item := &checkedBootstrap{image: a.Image, version: a.Version, config: config, adminToken: adminToken}
	c.current.Store(item)
	time.AfterFunc(5*time.Minute, func() { c.current.CompareAndSwap(item, nil) })
}

func (c *bootstrapCache) take(image, version string) *checkedBootstrap {
	item := c.current.Load()
	if item == nil || item.image != image || item.version != version || !c.current.CompareAndSwap(item, nil) {
		return nil
	}
	return item
}

type xrayBootstrapKey struct{}

// Preparation only runs isolated checks. Keep the WSS reader free for the serving core.
func startPreparation(ctx context.Context, slot chan struct{}, drivers map[string]coreDriver, msg *controlEnvelope, progress bool, send func(*controlEnvelope) error) {
	select {
	case slot <- struct{}{}:
	default:
		// A concurrent request must receive a negative receipt, never a false ready.
		drivers = nil
	}
	go func() {
		if drivers != nil {
			defer func() { <-slot }()
		}
		work := withCoreProgress(ctx, progress, msg, send)
		reply, err := executeCoreCommand(work, drivers, msg)
		if err == nil && ctx.Err() == nil {
			_ = send(reply)
		}
	}()
}

func prepareCore(ctx context.Context, driver coreDriver, raw []byte, result map[string]any) error {
	var candidate prepareArtifact
	if decodeCommand(raw, &candidate) != nil {
		return errCoreCommand
	}
	var err error
	switch d := driver.(type) {
	case *blazeCoreDriver:
		runtime, ok := d.engine.(*blazeChildRuntime)
		if !ok {
			return errCoreCommand
		}
		err = runtime.prepareBlaze(ctx, candidate)
	case *xrayCoreDriver:
		runtime := xrayReleaseRuntime{dir: d.stateDir, socket: d.socket}
		err = runtime.prepareXray(ctx, candidate, &d.prepared)
	default:
		return errCoreCommand
	}
	if err != nil {
		return err
	}
	result["image"], result["version"] = candidate.Image, candidate.Version
	return nil
}

func (r *blazeChildRuntime) hasBlazeImage(ctx context.Context, image string) bool {
	if !blazeOfficialImageRE.MatchString(image) {
		return false
	}
	out, err := r.run(ctx, 5*time.Second, "image", "inspect", "--format", `{{join .RepoDigests ","}}`, image)
	if err == nil {
		for _, ref := range strings.Split(strings.TrimSpace(out), ",") {
			if ref == image {
				return true
			}
		}
	}
	return false
}

func (r *blazeChildRuntime) prepareBlaze(ctx context.Context, a prepareArtifact) error {
	if a.Config != nil || !blazeDriverSupported() || !blazeOfficialImageRE.MatchString(a.Image) || !validBlazeOfficialVersion(a.Version) {
		return errCoreCommand
	}
	if a.Token != "" {
		if !validPullToken(a.Token) {
			return errCoreCommand
		}
		ctx = context.WithValue(ctx, blazeGrantKey{}, a.Token)
	}
	if err := r.pullAndCheckBlazeVersion(ctx, a.Image, a.Version); err != nil {
		return err
	}
	tmp, err := os.MkdirTemp(r.stateDir, ".stage-blaze-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	scratch := blazeChildRuntime{runner: r.runner, stateDir: tmp}
	bindings, err := scratch.createBlazeBootstrap(1, a.Image, a.Version, nil)
	if err != nil {
		return err
	}
	if err = scratch.checkBlazeBootstrap(ctx, a.Image, bindings); err != nil {
		return err
	}
	base, err := scratch.generationDir(1)
	if err != nil {
		return err
	}
	config, err := readBlazePrivateFile(filepath.Join(base, "config", "config.json"), 1<<20)
	if err != nil {
		return err
	}
	token, err := readBlazePrivateFile(filepath.Join(base, "admin-token"), 4096)
	if err != nil {
		return err
	}
	if a.Profile != nil {
		if err = scratch.checkCandidate(ctx, a, bindings, base, token); err != nil {
			return err
		}
	}
	r.prepared.remember(a, config, token)
	return nil
}

func (r xrayReleaseRuntime) prepareXray(ctx context.Context, a prepareArtifact, cache *bootstrapCache) error {
	if a.Profile != nil || a.Token != "" || !xrayReleaseImageRE.MatchString(a.Image) || !validXrayReleaseVersion(a.Version) {
		return errCoreCommand
	}
	tmp, err := os.MkdirTemp(r.dir, ".stage-xray-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	r.dir = tmp
	id, err := r.stagePinned(ctx, a.Image)
	if err != nil {
		return err
	}
	coreProgress(ctx, "verifying")
	config, err := injectXrayControlAPI(json.RawMessage(xrayBootstrap), xrayControlSocket)
	if err != nil {
		return err
	}
	file, err := privateXrayFile(tmp, "config.json")
	if err != nil {
		return err
	}
	if err = writePrivateFile(file, config); err != nil {
		return err
	}
	if err = r.preflight(ctx, xrayReleaseArtifact{Image: a.Image, Version: a.Version}, id); err != nil {
		return err
	}
	if a.Config != nil {
		if err = validXrayConfig(a.Config); err != nil {
			return err
		}
		secured, buildErr := privateXrayConfig(tmp, a.Config, installXrayTLS)
		if buildErr != nil {
			return errCoreCommand
		}
		candidate, buildErr := injectXrayControlAPI(secured, xrayControlSocket)
		if buildErr != nil || writePrivateFile(file, candidate) != nil {
			return errCoreCommand
		}
		if err = r.testInstalledXrayConfig(ctx, xrayReleaseArtifact{Image: a.Image, Version: a.Version}); err != nil {
			return err
		}
	}
	cache.remember(a, config, nil)
	return nil
}

// Validate the selected profile in the scratch generation only. Cache only the clean bootstrap.
func (r *blazeChildRuntime) checkCandidate(ctx context.Context, a prepareArtifact, bindings blazeBootstrapBindings, base string, token []byte) error {
	message, err := newControlMessage("", blazeProfileKind, blazeCoreID, 1, a.Profile)
	if err != nil {
		return err
	}
	message.Operation = "check"
	profile, err := decodeBlazeDocumentProfile(message)
	if err != nil {
		return err
	}
	raw, err := materializeBlazeDocumentProfile(profile, string(token))
	if err != nil {
		return err
	}
	raw, err = preserveManagedAccess(base, raw)
	if err != nil {
		return err
	}
	dir := filepath.Join(base, "config")
	files, err := prepareBlazeTLS(dir, profile.Revision, []byte("{}"), raw)
	if err != nil {
		return err
	}
	defer files.discard()
	if err = writeBlazePrivate(filepath.Join(dir, "config.json"), files.preview); err != nil {
		return err
	}
	return r.checkBlazeBootstrap(ctx, a.Image, bindings)
}
