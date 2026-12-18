package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"time"
)

const blazeReplacementKind = "blaze_replacement"
const blazeReplacementResultKind = "blaze_replacement_result"
const blazeArchiveCapability = "blazecore.official-archive.v1"
const blazeReplacementCapability = "blazecore.replacement.v1"
const blazeActivationCapability = "blazecore.replacement-activation.v1"
const maxBlazeWireInteger = 1<<53 - 1

var blazeArchiveSHA = regexp.MustCompile("^sha256:[0-9a-f]{64}$")
var blazeReleaseSHA = regexp.MustCompile("^[0-9a-f]{40}$")

type blazeReplacementBaseline struct {
	NodeUUID              string  `json:"node_uuid"`
	Generation            int     `json:"generation"`
	PriorImage            string  `json:"prior_image"`
	PriorArchiveDigest    string  `json:"prior_archive_digest,omitempty"`
	PriorArchiveVersion   string  `json:"prior_archive_version,omitempty"`
	PriorLauncherImage    string  `json:"prior_launcher_image,omitempty"`
	PriorExecutableDigest string  `json:"prior_executable_digest,omitempty"`
	ProfileRevision       int     `json:"profile_revision"`
	SourceConfigID        *string `json:"source_config_id"`
	SourceRevision        *int    `json:"source_revision"`
	TLSPresetID           *string `json:"tls_preset_id"`
	TLSRevision           *int    `json:"tls_revision"`
	GroupID               *int64  `json:"group_id"`
	Epoch                 *string `json:"epoch"`
	NativeGeneration      *string `json:"native_generation"`
}

type blazeReplacementArtifact struct {
	Provider      string `json:"provider"`
	ReleaseID     int64  `json:"release_id"`
	Tag           string `json:"tag"`
	Version       string `json:"version"`
	SourceSHA     string `json:"source_sha"`
	AssetID       int64  `json:"asset_id"`
	AssetName     string `json:"asset_name"`
	AssetSize     int64  `json:"asset_size"`
	ArchiveDigest string `json:"archive_digest"`
	LauncherImage string `json:"launcher_image"`
}

type blazeReplacementRequest struct {
	OperationID         string                   `json:"operation_id"`
	Baseline            blazeReplacementBaseline `json:"baseline"`
	TargetGeneration    int                      `json:"target_generation"`
	Artifact            blazeReplacementArtifact `json:"artifact"`
	ExpiresAt           int64                    `json:"expires_at"`
	PreparedFingerprint string                   `json:"prepared_fingerprint,omitempty"`
	CommitDeadline      *int64                   `json:"commit_deadline,omitempty"`
}

type blazeReplacementPrior struct {
	ChildID          string                    `json:"child_id"`
	Generation       int                       `json:"generation"`
	Image            string                    `json:"image"`
	ConfigHash       string                    `json:"config_hash"`
	Epoch            string                    `json:"epoch"`
	NativeGeneration uint64                    `json:"native_generation"`
	ProfileRevision  int                       `json:"profile_revision"`
	Archive          blazePriorArchiveIdentity `json:"archive"`
}

type blazePriorArchiveIdentity struct {
	Digest           string `json:"digest,omitempty"`
	Version          string `json:"version,omitempty"`
	Launcher         string `json:"launcher,omitempty"`
	ExecutableDigest string `json:"executable_digest,omitempty"`
}

type blazeReplacementJournal struct {
	Request        blazeReplacementRequest `json:"request"`
	RequestHash    string                  `json:"request_hash"`
	Fingerprint    string                  `json:"fingerprint"`
	Prior          blazeReplacementPrior   `json:"prior"`
	Prepared       blazeArchivePrepared    `json:"prepared"`
	ConfigHash     string                  `json:"config_hash"`
	Phase          string                  `json:"phase"`
	Active         *blazeReplacementPrior  `json:"active,omitempty"`
	PriorState     *blazeState             `json:"prior_state,omitempty"`
	CommitDeadline int64                   `json:"commit_deadline,omitempty"`
}

func decodeBlazeReplacement(message *controlEnvelope) (blazeReplacementRequest, error) {
	var req blazeReplacementRequest
	if message == nil || message.Kind != blazeReplacementKind || message.CoreID != blazeCoreID || message.Payload == nil {
		return req, errors.New("invalid BlazeCore replacement envelope")
	}
	raw, err := json.Marshal(normalizeControlNumbers(message.Payload.AsMap()))
	if err != nil || len(raw) > 4096 || decodeBlazeReplacementJSON(raw, &req) != nil {
		return req, errors.New("invalid BlazeCore replacement payload")
	}
	if req.Baseline.NodeUUID != message.NodeUUID || uint64(req.Baseline.Generation) != message.Generation || !req.valid() {
		return req, errors.New("invalid BlazeCore replacement identity")
	}
	if !req.validAction(message.Operation) ||
		message.Operation == "prepare" && message.Payload.GetFields()["commit_deadline"] != nil {
		return req, errors.New("invalid BlazeCore replacement action")
	}
	return req, nil
}

func decodeBlazeReplacementJSON(raw []byte, target any) error {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return err
	}
	var trailing any
	if decoder.Decode(&trailing) != io.EOF {
		return errors.New("invalid trailing BlazeCore replacement data")
	}
	return nil
}

func (r blazeReplacementRequest) valid() bool {
	return blazeUUID.MatchString(r.OperationID) && r.Baseline.valid() &&
		r.TargetGeneration == r.Baseline.Generation+1 && r.TargetGeneration <= blazeMaxGeneration &&
		r.ExpiresAt > 0 && r.Artifact.valid()
}

func (r blazeReplacementRequest) validAction(action string) bool {
	return (action == "prepare" && r.PreparedFingerprint == "" && r.CommitDeadline == nil) ||
		(action == "confirm" && blazeDockerID.MatchString(r.PreparedFingerprint) &&
			r.CommitDeadline != nil && *r.CommitDeadline > 0 && *r.CommitDeadline <= r.ExpiresAt)
}

func (r blazeReplacementRequest) current(now time.Time) bool {
	return r.ExpiresAt > now.Unix() && r.ExpiresAt <= now.Add(30*time.Minute).Unix()
}

func (b blazeReplacementBaseline) valid() bool {
	return blazeUUID.MatchString(b.NodeUUID) && b.Generation > 0 && b.Generation < blazeMaxGeneration &&
		b.validPriorRelease() && validBlazeReplacementProfile(b) &&
		validBlazeReplacementRevision(b.SourceConfigID, b.SourceRevision) &&
		validBlazeReplacementRevision(b.TLSPresetID, b.TLSRevision) && (b.GroupID == nil ||
		(*b.GroupID > 0 && *b.GroupID <= maxBlazeWireInteger))
}

func (a blazePriorArchiveIdentity) valid() bool {
	return blazeArchiveSHA.MatchString(a.Digest) && validBlazeOfficialVersion(a.Version) &&
		a.Launcher == blazeArchiveLauncher && blazeArchiveSHA.MatchString(a.ExecutableDigest)
}

func (b blazeReplacementBaseline) priorArchive() blazePriorArchiveIdentity {
	return blazePriorArchiveIdentity{Digest: b.PriorArchiveDigest, Version: b.PriorArchiveVersion,
		Launcher: b.PriorLauncherImage, ExecutableDigest: b.PriorExecutableDigest}
}

func (b blazeReplacementBaseline) validPriorRelease() bool {
	a := b.priorArchive()
	return (b.PriorImage == "" && a.valid()) ||
		((blazeImageRE.MatchString(b.PriorImage) || blazeOfficialImageRE.MatchString(b.PriorImage)) && a == (blazePriorArchiveIdentity{}))
}

func (b blazeReplacementBaseline) localCarrier() string {
	if b.PriorImage == "" {
		return blazeArchiveLauncher
	}
	return b.PriorImage
}

func (p blazeArchivePrepared) priorArchiveIdentity() blazePriorArchiveIdentity {
	return blazePriorArchiveIdentity{Digest: p.Release.ArchiveDigest, Version: p.Version,
		Launcher: p.Launcher, ExecutableDigest: canonicalBlazeExecutableDigest(p.ExecutableDigest)}
}

func validBlazeReplacementProfile(b blazeReplacementBaseline) bool {
	if b.ProfileRevision == 0 {
		return b.Epoch == nil && b.NativeGeneration == nil && b.SourceConfigID == nil &&
			b.TLSPresetID == nil && b.GroupID == nil
	}
	if b.ProfileRevision < 0 || b.ProfileRevision > blazeMaxGeneration || b.Epoch == nil || b.NativeGeneration == nil {
		return false
	}
	native, err := strconv.ParseUint(*b.NativeGeneration, 10, 64)
	return err == nil && native > 0 && blazeUUID.MatchString(*b.Epoch) &&
		*b.NativeGeneration == strconv.FormatUint(native, 10)
}

func validBlazeReplacementRevision(id *string, revision *int) bool {
	return (id == nil && revision == nil) || (id != nil && revision != nil &&
		blazeUUID.MatchString(*id) && *revision > 0 && *revision <= blazeMaxGeneration)
}

func (a blazeReplacementArtifact) valid() bool {
	return a.Provider == blazeArchiveProvider && a.ReleaseID > 0 && a.ReleaseID <= maxBlazeWireInteger &&
		validBlazeOfficialVersion(a.Version) && a.Tag == "v"+a.Version && blazeReleaseSHA.MatchString(a.SourceSHA) &&
		a.AssetID > 0 && a.AssetID <= maxBlazeWireInteger && a.AssetName == blazeArchiveAssetName && a.AssetSize > 0 &&
		a.AssetSize <= 128*1024*1024 && blazeArchiveSHA.MatchString(a.ArchiveDigest) &&
		a.LauncherImage == blazeArchiveLauncher
}

func (r blazeReplacementRequest) archive() blazeArchiveReleaseRequest {
	a := r.Artifact
	return blazeArchiveReleaseRequest{
		OperationID: r.OperationID, Generation: r.TargetGeneration, ReleaseID: a.ReleaseID,
		Tag: a.Tag, Version: a.Version, SourceSHA: a.SourceSHA, Provider: a.Provider,
		AssetID: a.AssetID, AssetName: a.AssetName, AssetSize: a.AssetSize,
		ArchiveDigest: a.ArchiveDigest, Launcher: a.LauncherImage,
	}
}

func hashBlazeReplacementJSON(value any) string {
	raw, _ := json.Marshal(value)
	return hashBlazeReplacementBytes(raw)
}

func hashBlazeReplacementBytes(raw []byte) string {
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func (r blazeReplacementRequest) hash() string {
	r.PreparedFingerprint = ""
	r.CommitDeadline = nil
	return hashBlazeReplacementJSON(r)
}

func (j blazeReplacementJournal) fingerprint() string {
	j.Fingerprint = ""
	j.Phase = ""
	j.Active = nil
	j.PriorState = nil
	j.CommitDeadline = 0
	return hashBlazeReplacementJSON(j)
}

func (b blazeReplacementBaseline) matches(prior blazeReplacementPrior) bool {
	if b.Generation != prior.Generation || b.localCarrier() != prior.Image ||
		b.priorArchive() != prior.Archive || b.ProfileRevision != prior.ProfileRevision {
		return false
	}
	return b.ProfileRevision == 0 || (*b.Epoch == prior.Epoch &&
		*b.NativeGeneration == strconv.FormatUint(prior.NativeGeneration, 10))
}

func (j blazeReplacementJournal) valid() bool {
	return j.Request.valid() && j.Request.validAction("prepare") && j.validCommitDeadline() && j.RequestHash == j.Request.hash() &&
		j.Fingerprint == j.fingerprint() && blazeDockerID.MatchString(j.ConfigHash) &&
		j.Request.Baseline.matches(j.Prior) && j.Prior.valid() && j.validPrepared() && j.validPhase()
}

func (j blazeReplacementJournal) validCommitDeadline() bool {
	return j.CommitDeadline >= 0 && j.CommitDeadline <= j.Request.ExpiresAt &&
		(j.Phase == "prepared" || j.CommitDeadline > 0)
}

func (j blazeReplacementJournal) preparationCurrent(now time.Time) bool {
	return j.Request.current(now) && (j.CommitDeadline == 0 || j.CommitDeadline > now.Unix())
}

func (p blazeReplacementPrior) valid() bool {
	return blazeDockerID.MatchString(p.ChildID) && blazeDockerID.MatchString(p.ConfigHash) &&
		blazeUUID.MatchString(p.Epoch) && p.NativeGeneration > 0 && p.Generation > 0 &&
		p.Generation <= blazeMaxGeneration && p.validRelease()
}

func (p blazeReplacementPrior) validRelease() bool {
	if p.Image == blazeArchiveLauncher {
		return p.Archive.valid()
	}
	return p.Archive == (blazePriorArchiveIdentity{}) && blazeManagedImage(p.Image)
}

func (j blazeReplacementJournal) validPhase() bool {
	switch j.Phase {
	case "prepared":
		return j.Active == nil && j.PriorState == nil
	case "switching", "rollback_unknown":
		return j.Active == nil && j.validPriorState()
	case "running":
		return j.validPriorState() && j.Active != nil && j.Active.valid() && j.Active.Generation == j.Request.TargetGeneration &&
			j.Active.Image == j.Prepared.Launcher && j.Active.Archive == j.Prepared.priorArchiveIdentity() && j.Active.ConfigHash == j.ConfigHash &&
			j.Active.Epoch != j.Prior.Epoch && j.Active.ProfileRevision == j.Prior.ProfileRevision
	case "rolled_back":
		return j.validPriorState() && j.Active != nil && j.Active.valid() &&
			j.Active.ChildID == j.Prior.ChildID && j.Active.Image == j.Prior.Image && j.Active.Archive == j.Prior.Archive &&
			j.Active.Generation == j.Prior.Generation && j.Active.ProfileRevision == j.Prior.ProfileRevision &&
			j.Active.ConfigHash == j.Prior.ConfigHash
	}
	return false
}

func (j blazeReplacementJournal) validPriorState() bool {
	s := j.PriorState
	return s != nil && s.AppliedGeneration == j.Prior.Generation && s.LastGeneration == j.Prior.Generation &&
		s.Image == j.Prior.Image && s.Status == "running" && s.ResultStatus == "running" &&
		blazeDockerID.MatchString(s.RequestHash) && s.validRelease() &&
		(s.Image != blazeArchiveLauncher || s.Version == j.Prior.Archive.Version)
}

func (j blazeReplacementJournal) validPrepared() bool {
	return hashBlazeReplacementJSON(j.Prepared.Release) == hashBlazeReplacementJSON(j.Request.archive()) &&
		blazeArchiveSHA.MatchString(j.Prepared.LauncherImageID) &&
		blazeArchiveSHA.MatchString(canonicalBlazeExecutableDigest(j.Prepared.ExecutableDigest)) &&
		j.Prepared.Launcher == blazeArchiveLauncher && j.Prepared.Version == j.Request.Artifact.Version
}

func canonicalBlazeExecutableDigest(digest string) string {
	if blazeDockerID.MatchString(digest) {
		return "sha256:" + digest
	}
	return digest
}

func readBlazeReplacementJournal(state string) (blazeReplacementJournal, error) {
	var journal blazeReplacementJournal
	base, err := blazePrivateDir(state)
	if err != nil {
		return journal, err
	}
	path := filepath.Join(base, "release-replacement.json")
	if _, err := os.Lstat(path); errors.Is(err, os.ErrNotExist) {
		return journal, nil
	}
	raw, err := readBlazePrivateFile(path, 16384)
	if err != nil || decodeBlazeReplacementJSON(raw, &journal) != nil || !journal.valid() {
		return blazeReplacementJournal{}, errors.New("BlazeCore replacement journal invalid")
	}
	return journal, nil
}

func writeBlazeReplacementJournal(state string, journal blazeReplacementJournal) error {
	if !journal.valid() {
		return errors.New("BlazeCore replacement journal inconsistent")
	}
	base, err := blazePrivateDir(state)
	if err != nil {
		return err
	}
	raw, err := json.Marshal(journal)
	if err != nil {
		return err
	}
	return writeBlazePrivate(filepath.Join(base, "release-replacement.json"), raw)
}
