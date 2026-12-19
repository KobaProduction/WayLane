package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
)

const blazeArchiveConfigLimit = 4 << 20

var blazeArchiveSourceRE = regexp.MustCompile(`^[0-9a-f]{40}$`)
var blazeArchiveDigestRE = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)
var errBlazeArchiveStage = errors.New("official BlazeCore candidate could not be staged or rechecked")
var errBlazeArchiveCleanup = errors.New("isolated BlazeCore candidate cleanup not confirmed")

// The authenticated Panel sends only a descriptor it already matched to
// official GitHub build provenance. The Node never takes a caller-selected URL,
// launcher, destination or credentials; it independently verifies the asset
// identity, immutable launcher, exact candidate version and local readiness.
type blazeArchiveReleaseRequest struct {
	OperationID   string
	Generation    int
	ReleaseID     int64
	AssetID       int64
	AssetSize     int64
	AssetName     string
	Provider      string
	Launcher      string
	Tag           string
	SourceSHA     string
	Version       string
	ArchiveDigest string
}

type blazeArchivePrepared struct {
	Directory        string
	Executable       string
	ExecutableDigest string
	ConfigDigest     string
	Launcher         string
	LauncherImageID  string
	Version          string
	Release          blazeArchiveReleaseRequest
}

func (r blazeArchiveReleaseRequest) valid() bool {
	const maxExactInteger = 1<<53 - 1
	archive := blazeArchiveIdentity{size: r.AssetSize, digest: r.ArchiveDigest}
	return blazeUUID.MatchString(r.OperationID) && r.Generation > 0 && r.Generation <= blazeMaxGeneration &&
		r.ReleaseID > 0 && r.ReleaseID <= maxExactInteger && r.AssetID > 0 && r.AssetID <= maxExactInteger &&
		r.AssetName == blazeArchiveAssetName && r.Provider == blazeArchiveProvider &&
		r.Launcher == blazeArchiveLauncher && archive.valid() &&
		blazeArchiveSourceRE.MatchString(r.SourceSHA) && validBlazeOfficialVersion(r.Version) && r.Tag == "v"+r.Version
}

func (r blazeArchiveReleaseRequest) stagePrefix() string {
	hash := sha256.Sum256([]byte(r.OperationID))
	return "a-" + hex.EncodeToString(hash[:6]) + "-"
}

func (r *blazeChildRuntime) PrepareArchiveRelease(ctx context.Context, req blazeArchiveReleaseRequest) (out blazeArchivePrepared, err error) {
	if !blazeDriverSupported() || !req.valid() {
		return out, errBlazeArchiveStage
	}
	parent, err := blazePrivateDir(r.stateDir)
	if err != nil {
		return out, errBlazeArchiveStage
	}
	directory, err := os.MkdirTemp(parent, req.stagePrefix())
	if err != nil {
		return out, errBlazeArchiveStage
	}
	// No active generation path is ever removed. If proof-container cleanup
	// cannot be confirmed, retain this exact private stage for reconciliation.
	defer func() {
		if err != nil && !errors.Is(err, errBlazeArchiveCleanup) {
			_ = os.RemoveAll(directory)
		}
	}()
	return r.prepareArchiveInDirectory(ctx, req, directory)
}

func (r *blazeChildRuntime) prepareArchiveInDirectory(ctx context.Context, req blazeArchiveReleaseRequest, directory string) (blazeArchivePrepared, error) {
	p := blazeArchivePrepared{Directory: directory, Release: req, Launcher: blazeArchiveLauncher}
	asset, err := openBlazeArchiveRelease(ctx, blazeArchiveHTTPClient(), req)
	if err != nil {
		return p, err
	}
	artifact, err := prepareBlazeArchive(directory, asset, blazeArchiveIdentity{size: req.AssetSize, digest: req.ArchiveDigest})
	_ = asset.Close()
	if err != nil {
		return p, err
	}
	p.Executable, p.ExecutableDigest = artifact.path, artifact.digest
	if err = writeArchiveStageBootstrap(&p); err != nil {
		return p, err
	}
	p.LauncherImageID, err = r.acquireArchiveLauncher(ctx, p.Directory)
	if err != nil {
		return p, err
	}
	p.Version, err = r.proveArchiveShadow(ctx, p)
	if err != nil || p.Version != req.Version {
		if err != nil {
			return p, err
		}
		return p, errBlazeArchiveStage
	}
	if err = syncArchiveStageParent(p.Executable); err != nil {
		return p, err
	}
	return p, syncArchiveStageParent(directory)
}

func writeArchiveStageBootstrap(p *blazeArchivePrepared) error {
	for _, child := range []string{"config", "run", "docker-config"} {
		if err := os.Mkdir(filepath.Join(p.Directory, child), 0700); err != nil {
			return errBlazeArchiveStage
		}
	}
	secret, err := newBlazeSecret()
	if err != nil {
		return errBlazeArchiveStage
	}
	if writeBlazePrivate(filepath.Join(p.Directory, "admin-token"), []byte(secret)) != nil ||
		writeBlazePrivate(filepath.Join(p.Directory, "docker-config", "config.json"), []byte(blazeArchiveAnonymousDockerConfig)) != nil {
		return errBlazeArchiveStage
	}
	raw, err := blazeManagedDocumentConfig(blazeContainerSocketDir, secret)
	if err == nil && taggedRelease(p.Release.Version) {
		raw, err = taggedDocument(raw)
	}
	if err != nil {
		return errBlazeArchiveStage
	}
	if err = writeBlazePrivate(p.configPath(), raw); err != nil {
		return errBlazeArchiveStage
	}
	p.ConfigDigest = digestArchiveBytes(raw)
	return syncArchiveStageParent(p.configPath())
}

func (p blazeArchivePrepared) configPath() string {
	return filepath.Join(p.Directory, "config", "config.json")
}

func digestArchiveBytes(raw []byte) string {
	h := sha256.Sum256(raw)
	return "sha256:" + hex.EncodeToString(h[:])
}

func syncArchiveStageParent(path string) error {
	parent, err := os.Open(filepath.Dir(path))
	if err != nil {
		return errBlazeArchiveStage
	}
	defer parent.Close()
	if parent.Sync() != nil {
		return errBlazeArchiveStage
	}
	return nil
}

func archivePrivateDigest(path string, mode os.FileMode, max int64) (string, error) {
	before, err := os.Lstat(path)
	if err != nil || !before.Mode().IsRegular() || before.Mode().Perm() != mode || before.Size() < 1 || before.Size() > max {
		return "", errBlazeArchiveStage
	}
	file, err := os.Open(path)
	if err != nil {
		return "", errBlazeArchiveStage
	}
	defer file.Close()
	after, err := file.Stat()
	if err != nil || !os.SameFile(before, after) {
		return "", errBlazeArchiveStage
	}
	h := sha256.New()
	count, err := io.Copy(h, io.LimitReader(file, max+1))
	if err != nil || count != before.Size() {
		return "", errBlazeArchiveStage
	}
	return "sha256:" + hex.EncodeToString(h.Sum(nil)), nil
}

func (r *blazeChildRuntime) verifyArchiveStageFiles(p blazeArchivePrepared) error {
	parent, err := blazePrivateDir(r.stateDir)
	if err != nil || !p.Release.valid() || p.Version != p.Release.Version ||
		p.Launcher != blazeArchiveLauncher || !blazeArchiveDigestRE.MatchString(p.LauncherImageID) ||
		filepath.Clean(p.Directory) != p.Directory || filepath.Dir(p.Directory) != parent ||
		!strings.HasPrefix(filepath.Base(p.Directory), p.Release.stagePrefix()) || blazePrivateSubdir(p.Directory) != nil ||
		p.Executable != filepath.Join(p.Directory, "blazecore") {
		return errBlazeArchiveStage
	}
	for _, child := range []string{"config", "run", "docker-config"} {
		if blazePrivateSubdir(filepath.Join(p.Directory, child)) != nil {
			return errBlazeArchiveStage
		}
	}
	observed, err := archivePrivateDigest(p.Executable, 0500, blazeBinarySizeLimit)
	if err != nil || observed != p.ExecutableDigest {
		return errBlazeArchiveStage
	}
	observed, err = archivePrivateDigest(p.configPath(), 0600, blazeArchiveConfigLimit)
	if err != nil || observed != p.ConfigDigest {
		return errBlazeArchiveStage
	}
	return nil
}

func (r *blazeChildRuntime) VerifyPreparedArchive(ctx context.Context, p blazeArchivePrepared) error {
	if err := r.verifyArchiveStageFiles(p); err != nil {
		return err
	}
	id, err := r.inspectArchiveLauncher(ctx, p.Directory)
	if err != nil || id != p.LauncherImageID {
		return errBlazeArchiveStage
	}
	return r.checkArchiveConfiguration(ctx, p, "config.json")
}

// RecheckArchiveRelease accepts the exact candidate JSON assembled by Node
// from the previously authorized profile and this stage's private bearer. No
// previous image, launcher or live generation is mutated. It is not a fallback
// to bootstrap if an existing profile cannot be retained.
func (r *blazeChildRuntime) RecheckArchiveRelease(ctx context.Context, p *blazeArchivePrepared, raw []byte) error {
	if p == nil || len(raw) > blazeArchiveConfigLimit || r.verifyArchiveStageFiles(*p) != nil ||
		!matchesArchivePrivateManagement(p.Directory, raw) {
		return errBlazeArchiveStage
	}
	id, err := r.inspectArchiveLauncher(ctx, p.Directory)
	if err != nil || id != p.LauncherImageID {
		return errBlazeArchiveStage
	}
	if err = r.checkArchiveCandidateBytes(ctx, *p, raw); err != nil {
		return err
	}
	if err = writeBlazePrivate(p.configPath(), raw); err != nil {
		return errBlazeArchiveStage
	}
	p.ConfigDigest = digestArchiveBytes(raw)
	return nil
}

func matchesArchivePrivateManagement(directory string, raw []byte) bool {
	private, err := blazeManagementForGeneration(directory)
	if err != nil {
		return false
	}
	expected, err := blazeManagedDocumentConfig(blazeContainerSocketDir, private.secret)
	if err != nil {
		return false
	}
	var given, seed map[string]any
	if json.Unmarshal(raw, &given) != nil || given["version"] != float64(1) ||
		json.Unmarshal(expected, &seed) != nil || !reflect.DeepEqual(given["management"], seed["management"]) {
		return false
	}
	actual, expectedInbounds := nativeMap(given["inbounds"]), nativeMap(seed["inbounds"])
	for _, name := range []string{"waylane-blazecore-pilot", "waylane-blazecore-managed"} {
		candidate, reference := nativeMap(actual[name]), nativeMap(expectedInbounds[name])
		if candidate == nil || candidate["path"] != reference["path"] || !reflect.DeepEqual(candidate["protocol"], reference["protocol"]) {
			return false
		}
	}
	return true
}
