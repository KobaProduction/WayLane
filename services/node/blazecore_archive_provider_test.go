package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func archiveReleaseTestFixture() blazeArchiveReleaseRequest {
	return blazeArchiveReleaseRequest{
		OperationID: "11111111-1111-4111-8111-111111111111", Generation: 2,
		ReleaseID: 11, AssetID: 22, AssetName: blazeArchiveAssetName, AssetSize: 3,
		Provider: blazeArchiveProvider, Launcher: blazeArchiveLauncher,
		Tag: "v0.33", SourceSHA: strings.Repeat("a", 40), Version: "0.33",
		ArchiveDigest: digestArchiveBytes([]byte("abc")),
	}
}

type archiveHTTPFixture func(*http.Request) (*http.Response, error)

func (f archiveHTTPFixture) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func TestBlazeArchiveProviderBindsPublicReleaseAndExactAsset(t *testing.T) {
	for _, drift := range []string{"", "release_id", "asset_id", "archive_digest", "asset_size", "asset_url", "asset_name", "draft"} {
		t.Run(drift, func(t *testing.T) {
			expected := archiveReleaseTestFixture()
			metadata := blazeArchiveReleaseMetadata{ID: expected.ReleaseID, Tag: expected.Tag, Assets: []blazeArchiveAssetMetadata{{
				ID: expected.AssetID, Name: expected.AssetName, Size: expected.AssetSize, Digest: expected.ArchiveDigest,
				State: "uploaded", BrowserURL: expected.downloadURL(),
			}}}
			switch drift {
			case "release_id":
				metadata.ID++
			case "asset_id":
				metadata.Assets[0].ID++
			case "archive_digest":
				metadata.Assets[0].Digest = digestArchiveBytes([]byte("bad"))
			case "asset_size":
				metadata.Assets[0].Size++
			case "asset_url":
				metadata.Assets[0].BrowserURL = "https://else.invalid/file"
			case "asset_name":
				metadata.Assets[0].Name = "asset.tgz"
			case "draft":
				metadata.Draft = true
			}
			calls := 0
			transport := archiveHTTPFixture(func(req *http.Request) (*http.Response, error) {
				calls++
				if req.Header.Get("Authorization") != "" || req.Header.Get("Cookie") != "" || req.Method != http.MethodGet {
					t.Fatal("archive request used unexpected credentials or method")
				}
				switch req.URL.String() {
				case expected.metadataURL():
					data, _ := json.Marshal(metadata)
					return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(data))}, nil
				case expected.downloadURL():
					return &http.Response{StatusCode: 200, ContentLength: 3, Body: io.NopCloser(strings.NewReader("abc"))}, nil
				default:
					t.Fatal("request took unexpected URL")
					return nil, errBlazeArchiveDownload
				}
			})
			body, err := openBlazeArchiveRelease(context.Background(), &http.Client{Transport: transport}, expected)
			if drift != "" {
				if err == nil || calls != 1 {
					t.Fatalf("unbound asset requested: calls=%d, error=%v", calls, err)
				}
				return
			}
			if err != nil || calls != 2 {
				t.Fatalf("verified release was not opened: calls=%d error=%v", calls, err)
			}
			defer body.Close()
			data, err := io.ReadAll(body)
			if err != nil || string(data) != "abc" {
				t.Fatal("official binary response was not exposed to strict extractor")
			}
		})
	}
}

func TestBlazeArchiveProviderAllowsOnlyOneOfficialRepositoryRedirect(t *testing.T) {
	expected := archiveReleaseTestFixture()
	original, _ := http.NewRequest(http.MethodGet, expected.downloadURL(), nil)
	for _, item := range []struct {
		url     string
		allowed bool
	}{
		{"https://release-assets.githubusercontent.com/github-production-release-asset/1454288900/id?temporary=value", true},
		{"https://release-assets.githubusercontent.com/github-production-release-asset/999999999/id", false},
		{"https://release-assets.githubusercontent.com:8443/github-production-release-asset/1454288900/id", false},
		{"https://release-assets.githubusercontent.com.example.invalid/github-production-release-asset/1454288900/id", false},
		{"http://release-assets.githubusercontent.com/github-production-release-asset/1454288900/id", false},
		{"https://another.invalid/github-production-release-asset/1454288900/id", false},
	} {
		next, _ := http.NewRequest(http.MethodGet, item.url, nil)
		next.Header.Set("Authorization", "must-not-forward")
		next.Header.Set("Referer", "must-not-forward")
		err := blazeArchiveRedirect(next, []*http.Request{original})
		if (err == nil) != item.allowed {
			t.Fatalf("redirect boundary mismatch: %v", err)
		}
		if item.allowed && (next.Header.Get("Authorization") != "" || next.Header.Get("Referer") != "") {
			t.Fatal("secret/header propagated to asset CDN")
		}
		if blazeArchiveRedirect(next, []*http.Request{original, next}) == nil {
			t.Fatal("second redirect was allowed")
		}
	}
}

func TestBlazeArchiveProviderRejectsUnsuitableDescriptorBeforeHTTP(t *testing.T) {
	for _, change := range []func(*blazeArchiveReleaseRequest){
		func(r *blazeArchiveReleaseRequest) { r.ReleaseID = 0 },
		func(r *blazeArchiveReleaseRequest) { r.AssetID = 1 << 53 },
		func(r *blazeArchiveReleaseRequest) { r.AssetSize = blazeArchiveSizeLimit + 1 },
		func(r *blazeArchiveReleaseRequest) { r.Tag = "v0.34" },
		func(r *blazeArchiveReleaseRequest) { r.Provider = "oci" },
		func(r *blazeArchiveReleaseRequest) { r.ArchiveDigest = "sha256:abc" },
		func(r *blazeArchiveReleaseRequest) { r.Launcher = "gcr.io/distroless/cc-debian13:latest" },
		func(r *blazeArchiveReleaseRequest) { r.SourceSHA = "master" },
	} {
		rel := archiveReleaseTestFixture()
		change(&rel)
		if rel.valid() {
			t.Fatal("unsafe or not provenance-bound release descriptor accepted")
		}
	}
}

type archiveRuntimeDockerFixture struct {
	stage       blazeArchivePrepared
	running     bool
	name        string
	ranShadow   bool
	removedID   string
	version     string
	refuseCheck bool
}

func (f *archiveRuntimeDockerFixture) Run(_ context.Context, args ...string) (string, error) {
	if len(args) < 3 || args[0] != "--config" || args[1] != filepath.Join(f.stage.Directory, "docker-config") {
		return "", errors.New("archive command did not use private anonymous config")
	}
	args = args[2:]
	id := strings.Repeat("d", 64)
	switch args[0] {
	case "image":
		return "linux|amd64|" + f.stage.LauncherImageID + "|" + blazeArchiveLauncher, nil
	case "ps":
		if f.running {
			return f.name, nil
		}
		return "", nil
	case "inspect":
		if f.running && args[len(args)-1] == f.name {
			return strings.Join([]string{id, f.stage.LauncherImageID, blazeArchiveLauncher, blazeCoreID, filepath.Base(f.stage.Directory),
				fmt.Sprint(f.stage.Release.Generation), "true"}, "|"), nil
		}
	case "run":
		for _, required := range []string{"--network none", "--read-only", "--cap-drop ALL", "--security-opt no-new-privileges",
			"--pull never", "--user 0:0", f.stage.Executable + ",target=" + blazeExecutable + ",readonly", blazeArchiveLauncher} {
			if !strings.Contains(strings.Join(args, " "), required) {
				return "", errors.New("archive process lacked required sandbox invariant")
			}
		}
		if args[1] == "--rm" {
			if f.refuseCheck {
				return "", errors.New("reject invalid staged configuration")
			}
			return "", nil
		}
		if args[1] == "-d" && args[2] == "--name" {
			if f.running || !strings.Contains(strings.Join(args, " "), filepath.Join(f.stage.Directory, "proof", "run")) {
				return "", errors.New("shadow did not use its own private proof sockets")
			}
			f.running, f.name, f.ranShadow = true, args[3], true
			return id, nil
		}
	case "exec":
		if f.running && args[1] == id && args[2] == blazeExecutable && args[3] == "-V" {
			return f.version, nil
		}
	case "rm":
		if f.running && args[len(args)-1] == id {
			f.running, f.removedID = false, id
			return "", nil
		}
	}
	return "", errors.New("unexpected archive Docker operation")
}

func archivePreparedTestFixture(t *testing.T) (*blazeChildRuntime, blazeArchivePrepared, *archiveRuntimeDockerFixture) {
	t.Helper()
	root := privateBlazeTestState(t)
	parent, err := blazePrivateDir(root)
	if err != nil {
		t.Fatal(err)
	}
	release := archiveReleaseTestFixture()
	dir, err := os.MkdirTemp(parent, release.stagePrefix())
	if err != nil {
		t.Fatal(err)
	}
	executable := filepath.Join(dir, "blazecore")
	data := syntheticBlazeELF()
	if err = os.WriteFile(executable, data, 0500); err != nil {
		t.Fatal(err)
	}
	p := blazeArchivePrepared{Directory: dir, Executable: executable, ExecutableDigest: digestArchiveBytes(data),
		Version: release.Version, Launcher: blazeArchiveLauncher, LauncherImageID: "sha256:" + strings.Repeat("c", 64), Release: release}
	if err = writeArchiveStageBootstrap(&p); err != nil {
		t.Fatal(err)
	}
	docker := &archiveRuntimeDockerFixture{stage: p, version: "BlazeCore " + release.Version}
	runtime := &blazeChildRuntime{runner: docker, stateDir: root, probe: func(_ context.Context, path string) error {
		if path != filepath.Join(dir, "proof", "run", "proxy.sock") {
			return errBlazeArchiveProof
		}
		return nil
	}, officialManagementReady: func(_ context.Context, base string) error {
		if base != filepath.Join(dir, "proof") {
			return errBlazeArchiveProof
		}
		_, err := blazeManagementForGeneration(base)
		return err
	}}
	return runtime, p, docker
}

func TestBlazeArchiveProviderPreparesExactProfileAndChecksProof(t *testing.T) {
	runtime, p, docker := archivePreparedTestFixture(t)
	ctx := context.Background()
	config, err := os.ReadFile(p.configPath())
	if err != nil {
		t.Fatal(err)
	}
	originalDigest := p.ConfigDigest
	updated := append([]byte{32}, config...)
	docker.refuseCheck = true
	if runtime.RecheckArchiveRelease(ctx, &p, updated) == nil || p.ConfigDigest != originalDigest {
		t.Fatal("staged profile changed after rejected native validation")
	}
	docker.refuseCheck = false
	if err = runtime.RecheckArchiveRelease(ctx, &p, updated); err != nil || p.ConfigDigest != digestArchiveBytes(updated) {
		t.Fatalf("native-checked exact profile not staged: %v", err)
	}
	if err = runtime.VerifyPreparedArchive(ctx, p); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(p.configPath(), config, 0600); err != nil {
		t.Fatal(err)
	}
	if runtime.VerifyPreparedArchive(ctx, p) == nil {
		t.Fatal("same path with different prepared profile digest accepted")
	}
}

func TestBlazeArchiveProviderShadowConfirmsObservedVersionAndRemovesOnlyOwnChild(t *testing.T) {
	for _, version := range []string{"0.33", "0.34"} {
		t.Run(version, func(t *testing.T) {
			runtime, p, docker := archivePreparedTestFixture(t)
			docker.version = "BlazeCore " + version
			observed, err := runtime.proveArchiveShadow(context.Background(), p)
			if version == p.Release.Version && (err != nil || observed != version) {
				t.Fatalf("observed shadow result unavailable: %v", err)
			}
			if version != p.Release.Version && (err == nil || observed != "") {
				t.Fatal("wrong shadow version was reported as verified")
			}
			if !docker.ranShadow || docker.running || docker.removedID != strings.Repeat("d", 64) {
				t.Fatal("shadow container was not cleaned by its exact immutable ID")
			}
			if _, err = os.Stat(filepath.Join(p.Directory, "proof")); !errors.Is(err, os.ErrNotExist) {
				t.Fatal("private disposable proof files were not cleaned")
			}
			if err = blazePrivateSubdir(filepath.Join(p.Directory, "run")); err != nil {
				t.Fatal("prepared cutover socket directory was not retained")
			}
		})
	}
}
