package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const blazeArchiveOperationLabel = "waylane.core.archive.operation"
const blazeArchiveBinaryLabel = "waylane.core.archive.executable"

func (r *blazeChildRuntime) replacementPrior(
	ctx context.Context, generation int, image string,
) (blazeReplacementPrior, []byte, blazeProfileJournal, error) {
	var proof blazeReplacementPrior
	var journal blazeProfileJournal
	child, err := r.ownedChild(ctx)
	if err != nil || child == nil || !child.running || child.generation != generation || child.image != image {
		return proof, nil, journal, errors.New("BlazeCore replacement needs the exact running owned child")
	}
	base, err := r.generationDir(generation)
	if err != nil {
		return proof, nil, journal, err
	}
	return r.observeReplacementChild(ctx, child, base)
}

func (r *blazeChildRuntime) observeReplacementChild(
	ctx context.Context, child *blazeChild, base string,
) (blazeReplacementPrior, []byte, blazeProfileJournal, error) {
	var zero blazeReplacementPrior
	runtime, err := r.replacementManagementProof(ctx, child, base)
	if err != nil {
		return zero, nil, blazeProfileJournal{}, err
	}
	config, err := readReplacementConfig(base)
	if err != nil {
		return zero, nil, blazeProfileJournal{}, err
	}
	journal, err := readBlazeProfileJournal(base)
	if err != nil || !verifiedReplacementProfile(base, child.image, journal, runtime, config) {
		return zero, nil, blazeProfileJournal{}, errors.New("BlazeCore persisted profile is not the observed applied profile")
	}
	proof := blazeReplacementPrior{ChildID: child.id, Generation: child.generation, Image: child.image,
		ConfigHash: hashBlazeReplacementBytes(config), Epoch: runtime.Epoch, NativeGeneration: *runtime.Generation,
		ProfileRevision: journal.Revision}
	proof.Archive, err = r.observeActiveArchiveIdentity(ctx, child)
	if err != nil {
		return zero, nil, blazeProfileJournal{}, err
	}
	return proof, config, journal, nil
}

func (r *blazeChildRuntime) replacementManagementProof(
	ctx context.Context, child *blazeChild, base string,
) (blazeRuntimeSnapshot, error) {
	if r.Healthy(ctx, child.generation, child.image) != nil {
		return blazeRuntimeSnapshot{}, errors.New("BlazeCore replacement readiness unavailable")
	}
	m, err := blazeManagementForGeneration(base)
	if err != nil {
		return blazeRuntimeSnapshot{}, err
	}
	return m.Runtime(ctx)
}

func readReplacementConfig(base string) ([]byte, error) {
	dir := filepath.Join(base, "config")
	if blazePrivateSubdir(base) != nil || blazePrivateSubdir(dir) != nil {
		return nil, errors.New("BlazeCore replacement config directory unavailable")
	}
	return readBlazePrivateFile(filepath.Join(dir, "config.json"), 192000)
}

func verifiedReplacementProfile(base, image string, j blazeProfileJournal, rt blazeRuntimeSnapshot, raw []byte) bool {
	if j.Revision != 0 {
		return j.Status == "applied" && j.DocumentV1 && j.Epoch == rt.Epoch && j.NativeGeneration == *rt.Generation &&
			j.Hash == hashBlazeReplacementBytes(raw)
	}
	secret, err := readBlazePrivateFile(filepath.Join(base, "admin-token"), 64)
	if err != nil || !blazeSecretRE.Match(secret) {
		return false
	}
	known, err := blazeBootstrapConfig(image, string(secret))
	if err == nil && bytes.Equal(known, raw) {
		return true
	}
	tagged, err := taggedDocument(known)
	return err == nil && bytes.Equal(tagged, raw)
}

func (r *blazeChildRuntime) activateArchiveReplacement(
	ctx context.Context, j blazeReplacementJournal, profile blazeProfileJournal, permit blazeArchiveCommitPermit,
) (blazeReplacementPrior, error) {
	if !permit.current() {
		return blazeReplacementPrior{}, errBlazeArchiveCommitExpired
	}
	candidate, err := r.promoteReplacementFiles(j)
	if err != nil {
		return blazeReplacementPrior{}, r.cancelUnstartedArchivePromotion(j, candidate, errBlazeArchivePriorChanged)
	}
	if err = r.retainReplacementPrior(ctx, j, permit); err != nil {
		if errors.Is(err, errBlazeArchiveCommitExpired) || errors.Is(err, errBlazeArchivePriorChanged) {
			err = r.cancelUnstartedArchivePromotion(j, candidate, err)
		}
		return blazeReplacementPrior{}, err
	}
	// The old child was already physically stopped. Finish the owned switch
	// or let the caller compensate even when the WSS has since gone away.
	work, cancel := context.WithTimeout(context.WithoutCancel(ctx), 55*time.Second)
	defer cancel()
	if err = r.startPreparedReplacement(work, candidate); err != nil {
		return blazeReplacementPrior{}, err
	}
	return r.observePreparedReplacement(work, j, candidate, profile)
}

func (r *blazeChildRuntime) cancelUnstartedArchivePromotion(
	j blazeReplacementJournal, p blazeArchivePrepared, reason error,
) error {
	if p.Directory == j.Prepared.Directory {
		return reason // no promotion occurred
	}
	base, err := r.generationDir(j.Request.TargetGeneration)
	stage := j.Prepared.Directory
	if err != nil || p.Directory != base || p.Executable != filepath.Join(base, "blazecore") ||
		filepath.Clean(stage) != stage || filepath.Dir(stage) != filepath.Dir(base) ||
		!strings.HasPrefix(filepath.Base(stage), j.Request.archive().stagePrefix()) ||
		j.Prepared.Executable != filepath.Join(stage, "blazecore") {
		return errBlazeArchiveUnstartedRecovery
	}
	_, stageStat := os.Lstat(j.Prepared.Directory)
	raw, err := readReplacementConfig(base)
	executable, digestErr := archivePrivateDigest(filepath.Join(base, "blazecore"), 0500, blazeBinarySizeLimit)
	if !errors.Is(stageStat, os.ErrNotExist) || err != nil || digestErr != nil ||
		hashBlazeReplacementBytes(raw) != j.ConfigHash || executable != p.ExecutableDigest ||
		blazePrivateSubdir(base) != nil {
		return errBlazeArchiveUnstartedRecovery
	}
	proof := filepath.Join(base, "archive.json")
	if info, err := os.Lstat(proof); err == nil {
		if !info.Mode().IsRegular() || info.Mode().Perm() != 0600 || os.Remove(proof) != nil ||
			syncArchiveStageParent(proof) != nil {
			return errBlazeArchiveUnstartedRecovery
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return errBlazeArchiveUnstartedRecovery
	}
	if os.Rename(base, stage) != nil || syncArchiveStageParent(stage) != nil {
		return errBlazeArchiveUnstartedRecovery
	}
	return reason
}

func (r *blazeChildRuntime) promoteReplacementFiles(j blazeReplacementJournal) (blazeArchivePrepared, error) {
	p := j.Prepared
	base, err := r.generationDir(p.Release.Generation)
	if err != nil || !r.ownReplacementStage(p, base) || r.verifyArchiveStageFiles(p) != nil {
		return p, errors.New("BlazeCore prepared private directory mismatch")
	}
	raw, err := readReplacementConfig(p.Directory)
	if err != nil || hashBlazeReplacementBytes(raw) != j.ConfigHash {
		return p, errors.New("BlazeCore prepared config changed")
	}
	if _, err := os.Lstat(base); !errors.Is(err, os.ErrNotExist) {
		return p, errors.New("BlazeCore target generation already exists")
	}
	if err := os.Rename(p.Directory, base); err != nil {
		return p, err
	}
	p.Directory, p.Executable = base, filepath.Join(base, "blazecore")
	if err := writeArchiveActiveProof(p); err != nil {
		return p, err
	}
	parent, err := os.Open(filepath.Dir(base))
	if err != nil {
		return p, err
	}
	defer parent.Close()
	return p, parent.Sync()
}

func (r *blazeChildRuntime) ownReplacementStage(p blazeArchivePrepared, dest string) bool {
	return p.Directory == filepath.Clean(p.Directory) && filepath.Dir(p.Directory) == filepath.Dir(dest) &&
		strings.HasPrefix(filepath.Base(p.Directory), "a-") &&
		p.Executable == filepath.Join(p.Directory, "blazecore") && blazePrivateSubdir(p.Directory) == nil &&
		blazePrivateSubdir(filepath.Join(p.Directory, "run")) == nil
}

func retainedBlazeChildName(operation string) string {
	return blazeChildName + "-rollback-" + operation
}

func (r *blazeChildRuntime) retainReplacementPrior(
	ctx context.Context, j blazeReplacementJournal, permit blazeArchiveCommitPermit,
) error {
	proof, releaseProof, err := permit.stopContext(ctx)
	if err != nil {
		return err
	}
	prior, _, _, err := r.replacementBaseline(proof, j.Prior.Generation, j.Prior.Image)
	releaseProof()
	if !permit.current() {
		return errBlazeArchiveCommitExpired
	}
	if err != nil || prior != j.Prior {
		return errBlazeArchivePriorChanged
	}
	stop, cleanup, err := permit.stopContext(ctx)
	if err != nil {
		return err
	}
	defer cleanup()
	if _, err = r.run(stop, 15*time.Second, "stop", "-t", "5", prior.ChildID); err != nil {
		return errors.New("BlazeCore previous child stop unconfirmed")
	}
	work, cancel := context.WithTimeout(context.WithoutCancel(ctx), 12*time.Second)
	defer cancel()
	child, err := r.ownedChild(work)
	if err != nil || child == nil || child.id != prior.ChildID || child.running {
		return errors.New("BlazeCore previous child is not confirmed stopped")
	}
	_, err = r.run(work, 5*time.Second, "rename", prior.ChildID, retainedBlazeChildName(j.Request.OperationID))
	return err
}

func (r *blazeChildRuntime) startPreparedReplacement(ctx context.Context, p blazeArchivePrepared) error {
	args := []string{"run", "-d", "--name", blazeChildName, "--label", "waylane.core.id=" + blazeCoreID,
		"--label", "waylane.core.generation=" + strconv.Itoa(p.Release.Generation),
		"--label", blazeArchiveOperationLabel + "=" + p.Release.OperationID,
		"--label", blazeArchiveBinaryLabel + "=" + canonicalBlazeExecutableDigest(p.ExecutableDigest),
		"--restart", "on-failure:3", "--network", "host"}
	args = append(args, p.containerArgs(filepath.Join(p.Directory, "run"))...)
	args = append(args, p.Launcher, "-t", "1", "--no-reload", blazeContainerConfig)
	if _, err := r.runArchiveDocker(ctx, 20*time.Second, p.Directory, args...); err != nil {
		return errors.New("BlazeCore archive child launch unconfirmed")
	}
	return r.waitBlazeReady(ctx, p.Release.Generation, p.Launcher)
}

func (r *blazeChildRuntime) observePreparedReplacement(
	ctx context.Context, j blazeReplacementJournal, p blazeArchivePrepared, profile blazeProfileJournal,
) (blazeReplacementPrior, error) {
	var zero blazeReplacementPrior
	child, err := r.ownedChild(ctx)
	if err != nil || child == nil || child.generation != p.Release.Generation || child.image != p.Launcher || !child.running {
		return zero, errors.New("BlazeCore archive child ownership unconfirmed")
	}
	if version, err := r.archiveObservedVersion(ctx, p, child.id); err != nil || version != p.Version {
		return zero, errors.New("BlazeCore running archive version mismatch")
	}
	native, err := r.replacementManagementProof(ctx, child, p.Directory)
	if err != nil || native.Epoch == j.Prior.Epoch || recordReappliedReplacementProfile(p.Directory, profile, j.ConfigHash, native) != nil {
		return zero, errors.New("BlazeCore archive profile reapply unconfirmed")
	}
	result, _, _, err := r.replacementPrior(ctx, child.generation, child.image)
	return result, err
}

func recordReappliedReplacementProfile(dir string, j blazeProfileJournal, digest string, rt blazeRuntimeSnapshot) error {
	if j.Revision == 0 {
		return nil
	}
	if rt.Generation == nil || !blazeUUID.MatchString(rt.Epoch) || j.Hash == "" || j.Status != "applied" || !j.DocumentV1 {
		return errors.New("BlazeCore previous applied profile proof unavailable")
	}
	j.Epoch, j.NativeGeneration, j.ConfirmedGeneration, j.Hash = rt.Epoch, *rt.Generation, *rt.Generation, digest
	return saveBlazeProfileJournal(dir, j)
}

func (r *blazeChildRuntime) restoreArchivePrior(
	ctx context.Context, j blazeReplacementJournal,
) (blazeReplacementPrior, error) {
	var zero blazeReplacementPrior
	if err := r.removeExactArchiveCandidate(ctx, j); err != nil {
		return zero, err
	}
	base, err := r.generationDir(j.Prior.Generation)
	if err != nil || !verifyPriorReplacementConfig(base, j.Prior) {
		return zero, errors.New("BlazeCore previous configuration ownership unconfirmed")
	}
	prior, err := r.restoreRetainedChild(ctx, j)
	if err != nil {
		return zero, err
	}
	recovered, err := r.proveRecoveredReplacement(ctx, prior, base, j.Prior)
	if err == nil {
		// Preserve the failed candidate for audit, but do not permanently
		// reserve the next generation after a proven rollback.
		r.quarantineFailedArchiveGeneration(j)
	}
	return recovered, err
}

func (r *blazeChildRuntime) removeExactArchiveCandidate(ctx context.Context, j blazeReplacementJournal) error {
	child, err := r.ownedChild(ctx)
	if err != nil || child == nil {
		return err
	}
	if child.id == j.Prior.ChildID && child.image == j.Prior.Image && child.generation == j.Prior.Generation {
		return nil
	}
	if child.image != j.Prepared.Launcher || child.generation != j.Request.TargetGeneration ||
		child.archiveOperation != j.Request.OperationID || child.archiveExecutable != canonicalBlazeExecutableDigest(j.Prepared.ExecutableDigest) {
		return errors.New("BlazeCore candidate ownership uncertain")
	}
	_, err = r.run(ctx, 15*time.Second, "rm", "-f", child.id)
	return err
}

func verifyPriorReplacementConfig(base string, prior blazeReplacementPrior) bool {
	raw, err := readReplacementConfig(base)
	if err != nil || hashBlazeReplacementBytes(raw) != prior.ConfigHash {
		return false
	}
	j, err := readBlazeProfileJournal(base)
	return err == nil && j.Revision == prior.ProfileRevision &&
		(j.Revision == 0 || (j.Hash == prior.ConfigHash && j.Status == "applied" && j.DocumentV1))
}

func (r *blazeChildRuntime) restoreRetainedChild(
	ctx context.Context, j blazeReplacementJournal,
) (*blazeChild, error) {
	old, err := r.inspectRetainedBlazeChild(ctx, j)
	if err != nil {
		return nil, err
	}
	if old.running {
		return old, nil
	}
	return r.restartRetainedBlazeChild(ctx, j.Prior, old.id)
}

func (r *blazeChildRuntime) inspectRetainedBlazeChild(ctx context.Context, j blazeReplacementJournal) (*blazeChild, error) {
	now, err := r.ownedChild(ctx)
	if err == nil && now != nil && now.id == j.Prior.ChildID && now.generation == j.Prior.Generation && now.image == j.Prior.Image {
		return now, nil
	}
	if err != nil || now != nil {
		return nil, errors.New("BlazeCore rollback active slot not free")
	}
	return r.renameRetainedBlazeChild(ctx, j)
}

func (r *blazeChildRuntime) renameRetainedBlazeChild(ctx context.Context, j blazeReplacementJournal) (*blazeChild, error) {
	name := retainedBlazeChildName(j.Request.OperationID)
	old, err := r.inspectBlazeChild(ctx, name)
	if err != nil || old.id != j.Prior.ChildID || old.image != j.Prior.Image || old.generation != j.Prior.Generation || old.running {
		return nil, errors.New("BlazeCore retained child identity unconfirmed")
	}
	if _, err := r.run(ctx, 8*time.Second, "rename", old.id, blazeChildName); err != nil {
		return nil, err
	}
	return old, nil
}

func (r *blazeChildRuntime) restartRetainedBlazeChild(ctx context.Context, prior blazeReplacementPrior, id string) (*blazeChild, error) {
	base, err := r.generationDir(prior.Generation)
	if err != nil || removeStoppedBlazeSockets(base) != nil {
		return nil, errors.New("BlazeCore stopped child socket cleanup uncertain")
	}
	if _, err = r.run(ctx, 12*time.Second, "start", id); err != nil {
		return nil, err
	}
	if err = r.waitBlazeReady(ctx, prior.Generation, prior.Image); err != nil {
		return nil, err
	}
	child, err := r.ownedChild(ctx)
	if err != nil || child == nil || child.id != id || !child.running {
		return nil, errors.New("BlazeCore previous child failed rollback readiness")
	}
	return child, nil
}

func removeStoppedBlazeSockets(base string) error {
	dir := filepath.Join(base, "run")
	if blazePrivateSubdir(dir) != nil {
		return errors.New("BlazeCore stopped runtime directory unavailable")
	}
	for _, name := range []string{"admin.sock", "proxy.sock", "vless.sock"} {
		path := filepath.Join(dir, name)
		info, err := os.Lstat(path)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil || info.Mode()&os.ModeSocket == 0 || os.Remove(path) != nil {
			return errors.New("unexpected BlazeCore stale socket path")
		}
	}
	return nil
}

func (r *blazeChildRuntime) proveRecoveredReplacement(
	ctx context.Context, child *blazeChild, base string, prior blazeReplacementPrior,
) (blazeReplacementPrior, error) {
	var zero blazeReplacementPrior
	if child.id != prior.ChildID || !verifyPriorReplacementConfig(base, prior) {
		return zero, errors.New("BlazeCore previous child/config changed during rollback")
	}
	native, err := r.replacementManagementProof(ctx, child, base)
	if err != nil {
		return zero, err
	}
	profile, err := readBlazeProfileJournal(base)
	if err != nil || recordReappliedReplacementProfile(base, profile, prior.ConfigHash, native) != nil {
		return zero, errors.New("BlazeCore restored profile unconfirmed")
	}
	observed, _, _, err := r.replacementPrior(ctx, child.generation, child.image)
	return observed, err
}

func writeArchiveActiveProof(p blazeArchivePrepared) error {
	raw, err := json.Marshal(p)
	if err != nil {
		return err
	}
	return writeBlazePrivate(filepath.Join(p.Directory, "archive.json"), raw)
}

func (r *blazeChildRuntime) readArchiveActiveProof(generation int) (blazeArchivePrepared, error) {
	var p blazeArchivePrepared
	base, err := r.generationDir(generation)
	if err != nil || blazePrivateSubdir(base) != nil {
		return p, errors.New("BlazeCore owned archive generation unavailable")
	}
	raw, err := readBlazePrivateFile(filepath.Join(base, "archive.json"), 8192)
	if err != nil || decodeBlazeReplacementJSON(raw, &p) != nil ||
		p.Release.Generation != generation || p.Directory != base || p.Executable != filepath.Join(base, "blazecore") ||
		p.Launcher != blazeArchiveLauncher || !blazeArchiveSHA.MatchString(p.LauncherImageID) ||
		!blazeUUID.MatchString(p.Release.OperationID) || !validBlazeOfficialVersion(p.Version) {
		return blazeArchivePrepared{}, errors.New("BlazeCore owned archive proof invalid")
	}
	return p, nil
}

func (r *blazeChildRuntime) verifyArchiveChildIdentity(ctx context.Context, child *blazeChild, name string) error {
	p, err := r.readArchiveActiveProof(child.generation)
	if err != nil {
		return err
	}
	const format = `{{.Image}}|{{index .Config.Labels "waylane.core.archive.operation"}}|{{index .Config.Labels "waylane.core.archive.executable"}}`
	labels, err := r.run(ctx, 5*time.Second, "inspect", "--format", format, child.id)
	digest := canonicalBlazeExecutableDigest(p.ExecutableDigest)
	if err != nil || labels != fmt.Sprintf("%s|%s|%s", p.LauncherImageID, p.Release.OperationID, digest) {
		return fmt.Errorf("BlazeCore archive child identity invalid (%s)", name)
	}
	if err := r.verifyArchiveMounts(ctx, child, p); err != nil {
		return err
	}
	child.archiveOperation, child.archiveExecutable = p.Release.OperationID, digest
	return nil
}

// Apply a regular profile using the same verified ELF and launcher, not the
// bare carrier and not a different executable fetched from a runtime tag.
func (r *blazeChildRuntime) checkActiveArchiveProfile(ctx context.Context, generation int) error {
	p, err := r.readArchiveActiveProof(generation)
	if err != nil {
		return err
	}
	return r.checkArchiveConfiguration(ctx, p, "candidate.json")
}

func (r *blazeChildRuntime) replacementBaseline(
	ctx context.Context, generation int, image string,
) (blazeReplacementPrior, []byte, blazeProfileJournal, error) {
	prior, raw, j, err := r.replacementPrior(ctx, generation, image)
	if err != nil || j.Revision != 0 {
		return prior, raw, j, err
	}
	base, err := r.generationDir(generation)
	if err != nil || proveUnboundBlazeBootstrap(ctx, base, prior.Epoch) != nil {
		return prior, nil, j, errors.New("BlazeCore default pilot is not proven free of grants")
	}
	return prior, raw, j, nil
}

func proveUnboundBlazeBootstrap(ctx context.Context, base, epoch string) error {
	m, err := blazeManagementForGeneration(base)
	if err != nil {
		return err
	}
	access, err := m.Access(ctx)
	if err != nil || access.Epoch != epoch || len(access.Subjects) != 0 {
		return errors.New("BlazeCore active pilot grants cannot be discarded")
	}
	return nil
}

type blazeArchiveMount struct {
	Type, Source, Destination string
	RW                        bool
}

func (r *blazeChildRuntime) verifyArchiveMounts(ctx context.Context, child *blazeChild, p blazeArchivePrepared) error {
	const format = `{{.HostConfig.Privileged}}|{{.HostConfig.ReadonlyRootfs}}|{{.Config.User}}|{{json .Config.Entrypoint}}|{{json .Mounts}}`
	out, err := r.run(ctx, 5*time.Second, "inspect", "--format", format, child.id)
	parts := strings.SplitN(out, "|", 5)
	if err != nil || len(parts) != 5 || parts[0] != "false" || parts[1] != "true" || parts[2] != "0:0" {
		return errors.New("BlazeCore owned archive hardening not verified")
	}
	var entry []string
	var mounts []blazeArchiveMount
	if json.Unmarshal([]byte(parts[3]), &entry) != nil || len(entry) != 1 || entry[0] != blazeExecutable ||
		json.Unmarshal([]byte(parts[4]), &mounts) != nil || !exactArchiveMounts(p, mounts) {
		return errors.New("BlazeCore archive entrypoint or bind scope not verified")
	}
	return nil
}

func exactArchiveMounts(p blazeArchivePrepared, actual []blazeArchiveMount) bool {
	expected := map[string]blazeArchiveMount{
		blazeExecutable:         {Type: "bind", Source: p.Executable, Destination: blazeExecutable},
		"/etc/blazecore":        {Type: "bind", Source: filepath.Join(p.Directory, "config"), Destination: "/etc/blazecore"},
		blazeContainerSocketDir: {Type: "bind", Source: filepath.Join(p.Directory, "run"), Destination: blazeContainerSocketDir, RW: true},
	}
	for _, m := range actual {
		if want, exists := expected[m.Destination]; !exists || want != m {
			return false
		}
		delete(expected, m.Destination)
	}
	return len(expected) == 0
}

func (r *blazeChildRuntime) quarantineFailedArchiveGeneration(j blazeReplacementJournal) {
	base, err := r.generationDir(j.Request.TargetGeneration)
	if err != nil {
		return
	}
	arch, err := r.readArchiveActiveProof(j.Request.TargetGeneration)
	if err != nil || arch.Release.OperationID != j.Request.OperationID || arch.ExecutableDigest != j.Prepared.ExecutableDigest ||
		arch.ConfigDigest != j.Prepared.ConfigDigest || arch.Directory != base {
		return
	}
	dir := filepath.Dir(base)
	target := filepath.Join(dir, "failed-"+j.Request.OperationID)
	if _, err := os.Lstat(target); !errors.Is(err, os.ErrNotExist) {
		return
	}
	if os.Rename(base, target) != nil {
		return
	}
	parent, err := os.Open(dir)
	if err == nil {
		defer parent.Close()
		_ = parent.Sync()
	}
}

func (r *blazeChildRuntime) observeActiveArchiveIdentity(ctx context.Context, child *blazeChild) (blazePriorArchiveIdentity, error) {
	var zero blazePriorArchiveIdentity
	if child.image != blazeArchiveLauncher {
		return zero, nil
	}
	p, err := r.readArchiveActiveProof(child.generation)
	if err != nil || p.Release.OperationID != child.archiveOperation || p.ExecutableDigest != child.archiveExecutable {
		return zero, errors.New("BlazeCore prior archive ownership changed")
	}
	digest, err := archivePrivateDigest(p.Executable, 0500, blazeBinarySizeLimit)
	if err != nil || digest != p.ExecutableDigest {
		return zero, errors.New("BlazeCore prior archive image carrier is not runtime proof")
	}
	version, err := r.archiveObservedVersion(ctx, p, child.id)
	if err != nil || version != p.Version || !p.priorArchiveIdentity().valid() {
		return zero, errors.New("BlazeCore prior archive version unconfirmed")
	}
	return p.priorArchiveIdentity(), nil
}
