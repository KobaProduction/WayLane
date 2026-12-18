package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"time"
)

const xrayReleaseKind = "core_release_install"
const xrayReleaseResultKind = "core_release_install_result"
const xrayReleaseCapability = "xray.official-release-install.v1"
const xrayReleaseObserveCapability = "xray.official-release-observe.v1"
const xrayReleaseProvider = "xtls_oci_v1"
const xrayReleaseCore = "xray/default"

var xrayReleaseImageRE = regexp.MustCompile(`^ghcr[.]io/xtls/xray-core@sha256:[0-9a-f]{64}$`)
var xrayReleaseVersionRE = regexp.MustCompile(`^(0|[1-9][0-9]*)[.](0|[1-9][0-9]*)[.](0|[1-9][0-9]*)$`)
var xrayReleaseSourceRE = regexp.MustCompile(`^[0-9a-f]{40}$`)

type xrayReleaseArtifact struct {
	Provider  string `json:"provider"`
	Image     string `json:"image"`
	Version   string `json:"version"`
	SourceSHA string `json:"source_sha"`
}

type xrayReleaseBaseline struct {
	NodeUUID     string `json:"node_uuid"`
	Generation   int    `json:"generation"`
	ImageVersion string `json:"image_version"`
}

type xrayReleaseRequest struct {
	OperationID         string              `json:"operation_id"`
	Baseline            xrayReleaseBaseline `json:"baseline"`
	Artifact            xrayReleaseArtifact `json:"artifact"`
	TargetGeneration    int                 `json:"target_generation"`
	ExpiresAt           int64               `json:"expires_at"`
	PreparedFingerprint string              `json:"prepared_fingerprint,omitempty"`
	CommitDeadline      *int64              `json:"commit_deadline,omitempty"`
}

func validXrayReleaseVersion(version string) bool {
	return len(version) <= 32 && xrayReleaseVersionRE.MatchString(version)
}

func (a xrayReleaseArtifact) valid() bool {
	return a.Provider == xrayReleaseProvider && xrayReleaseImageRE.MatchString(a.Image) &&
		validXrayReleaseVersion(a.Version) && xrayReleaseSourceRE.MatchString(a.SourceSHA)
}

func (r xrayReleaseRequest) valid() bool {
	return releaseOperationUUID.MatchString(r.OperationID) && releaseOperationUUID.MatchString(r.Baseline.NodeUUID) &&
		r.Baseline.Generation > 0 && int64(r.Baseline.Generation) < int64(maxBlazeWireInteger) &&
		r.TargetGeneration > r.Baseline.Generation && r.TargetGeneration == r.Baseline.Generation+1 && validXrayReleaseVersion(r.Baseline.ImageVersion) &&
		r.Artifact.valid() && r.ExpiresAt > 0
}

func (r xrayReleaseRequest) validConfirm() bool {
	return blazeDockerID.MatchString(r.PreparedFingerprint) && r.CommitDeadline != nil &&
		*r.CommitDeadline > 0 && *r.CommitDeadline <= r.ExpiresAt
}

func (r xrayReleaseRequest) current(now time.Time) bool {
	return r.ExpiresAt > now.Unix() && r.ExpiresAt <= now.Add(30*time.Minute).Unix()
}

func (r xrayReleaseRequest) basis() xrayReleaseRequest {
	r.PreparedFingerprint = ""
	r.CommitDeadline = nil
	return r
}

func decodeXrayReleaseEnvelope(m *controlEnvelope) (xrayReleaseRequest, error) {
	var r xrayReleaseRequest
	if m == nil || m.Kind != xrayReleaseKind || m.CoreID != xrayReleaseCore || m.Payload == nil {
		return r, errors.New("invalid Xray release envelope")
	}
	raw, err := json.Marshal(normalizeControlNumbers(m.Payload.AsMap()))
	if err != nil || len(raw) > 4096 || decodeBlazeReplacementJSON(raw, &r) != nil ||
		!r.valid() || m.NodeUUID != r.Baseline.NodeUUID || m.Generation != uint64(r.Baseline.Generation) {
		return r, errors.New("invalid Xray release identity")
	}
	switch m.Operation {
	case "prepare":
		if r != r.basis() || m.Payload.GetFields()["commit_deadline"] != nil {
			return r, errors.New("unexpected Xray commit authorization in preparation")
		}
	case "confirm":
		if !r.validConfirm() {
			return r, errors.New("invalid Xray release confirmation")
		}
	case "observe":
		if !blazeDockerID.MatchString(r.PreparedFingerprint) || r.CommitDeadline != nil ||
			m.Payload.GetFields()["commit_deadline"] != nil {
			return r, errors.New("invalid read-only Xray release observation")
		}
	default:
		return r, errors.New("unsupported Xray release operation")
	}
	return r, nil
}

type xrayReleaseObservation struct {
	ChildID     string `json:"child_id"`
	ImageID     string `json:"image_id"`
	Reference   string `json:"reference"`
	DigestPin   string `json:"digest_pin"`
	StartedAt   string `json:"started_at"`
	Version     string `json:"version"`
	Generation  int    `json:"generation"`
	ConfigHash  string `json:"config_hash"`
	ProfileHash string `json:"profile_hash"`
}

type xrayReleaseJournal struct {
	Request     xrayReleaseRequest      `json:"request"`
	Fingerprint string                  `json:"fingerprint"`
	Prior       xrayReleaseObservation  `json:"prior"`
	CandidateID string                  `json:"candidate_id"`
	Deadline    int64                   `json:"deadline,omitempty"`
	Phase       string                  `json:"phase"`
	Previous    *xrayLocalState         `json:"previous,omitempty"`
	Active      *xrayReleaseObservation `json:"active,omitempty"`
}

func (j xrayReleaseJournal) fingerprint() string {
	return hashBlazeReplacementJSON(struct {
		Request     xrayReleaseRequest
		Prior       xrayReleaseObservation
		CandidateID string
	}{j.Request.basis(), j.Prior, j.CandidateID})
}

func (o xrayReleaseObservation) valid() bool {
	return blazeDockerID.MatchString(o.ChildID) && blazeArchiveDigestRE.MatchString(o.ImageID) &&
		o.Reference != "" && xrayReleaseImageRE.MatchString(o.DigestPin) && o.StartedAt != "" && validXrayReleaseVersion(o.Version) && o.Generation > 0 &&
		blazeDockerID.MatchString(o.ConfigHash) && blazeDockerID.MatchString(o.ProfileHash)
}

func (j xrayReleaseJournal) valid() bool {
	if !j.Request.valid() || j.Request != j.Request.basis() || !j.Prior.valid() ||
		j.Prior.Generation != j.Request.Baseline.Generation || j.Prior.Version != j.Request.Baseline.ImageVersion ||
		!blazeArchiveDigestRE.MatchString(j.CandidateID) || j.Fingerprint != j.fingerprint() ||
		j.Deadline < 0 || j.Deadline > j.Request.ExpiresAt {
		return false
	}
	return j.validPhase()
}

func (j xrayReleaseJournal) validPrevious() bool {
	if j.Previous == nil || j.Previous.Generation != j.Prior.Generation ||
		j.Previous.ImageVersion != j.Prior.Version || j.Previous.Status != "running" ||
		hashBlazeReplacementBytes(j.Previous.Config) != j.Prior.ConfigHash {
		return false
	}
	image, err := j.Previous.imageForVersion(j.Previous.ImageVersion)
	return err == nil && image == j.Prior.Reference
}

func (j xrayReleaseJournal) validPhase() bool {
	switch j.Phase {
	case "prepared":
		return j.Active == nil && j.Previous == nil
	case "switching", "rollback_unknown":
		return j.Deadline > 0 && j.validPrevious() && j.Active == nil
	case "running":
		return j.Deadline > 0 && j.validPrevious() && j.Active != nil && j.Active.valid() &&
			j.Active.Generation == j.Request.TargetGeneration && j.Active.ImageID == j.CandidateID &&
			j.Active.Reference == j.Request.Artifact.Image && j.Active.DigestPin == j.Request.Artifact.Image && j.Active.Version == j.Request.Artifact.Version &&
			j.Active.ConfigHash == j.Prior.ConfigHash && j.Active.ProfileHash == j.Prior.ProfileHash
	case "rolled_back":
		return j.Deadline > 0 && j.validPrevious() && j.Active != nil && j.Active.valid() &&
			sameXrayPrior(j.Prior, *j.Active)
	}
	return false
}

func sameXrayPrior(prior, active xrayReleaseObservation) bool {
	prior.StartedAt = active.StartedAt
	return prior == active
}

func xrayReleaseJournalPath(dir string) (string, error) {
	path, err := privateXrayFile(dir, "release-install.json")
	if err != nil || blazePrivateSubdir(filepath.Dir(path)) != nil {
		return "", errors.New("private Xray release directory unavailable")
	}
	return path, nil
}

func readXrayReleaseJournal(dir string) (xrayReleaseJournal, error) {
	var j xrayReleaseJournal
	path, err := xrayReleaseJournalPath(dir)
	if err != nil {
		return j, err
	}
	if _, err = os.Lstat(path); errors.Is(err, os.ErrNotExist) {
		return j, nil
	}
	raw, err := readBlazePrivateFile(path, 1100000)
	if err != nil || decodeBlazeReplacementJSON(raw, &j) != nil || !j.valid() {
		return j, errors.New("invalid Xray release journal")
	}
	return j, nil
}

func writeXrayReleaseJournal(dir string, j xrayReleaseJournal) error {
	if !j.valid() {
		return errors.New("inconsistent Xray release journal")
	}
	path, err := xrayReleaseJournalPath(dir)
	if err != nil {
		return err
	}
	raw, err := json.Marshal(j)
	if err != nil {
		return err
	}
	return writeBlazePrivate(path, raw)
}

type xrayReleasePermit struct {
	ctx      context.Context
	deadline int64
}

func (p xrayReleasePermit) current() bool {
	return p.ctx != nil && p.ctx.Err() == nil && time.Now().Unix() < p.deadline
}

func (p xrayReleasePermit) proofContext() (context.Context, context.CancelFunc) {
	return context.WithDeadline(p.ctx, time.Unix(p.deadline, 0))
}
