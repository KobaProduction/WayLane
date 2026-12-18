package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"
)

const blazeArchiveProvider = "github_linux_amd64_archive_v1"
const blazeArchiveAssetName = "blazecore-linux-amd64.tar.gz"
const blazeArchiveRepository = "KobaProduction/BlazeCore"
const blazeArchiveMetadataLimit = 1 << 20

var errBlazeArchiveDownload = errors.New("official BlazeCore release asset unavailable or not verified")

func blazeArchiveHTTPClient() *http.Client {
	transport := &http.Transport{
		DialContext:           (&net.Dialer{Timeout: 8 * time.Second, KeepAlive: 15 * time.Second}).DialContext,
		TLSClientConfig:       &tls.Config{MinVersion: tls.VersionTLS12},
		TLSHandshakeTimeout:   8 * time.Second,
		ResponseHeaderTimeout: 12 * time.Second,
		DisableKeepAlives:     true,
		DisableCompression:    true,
	}
	return &http.Client{Transport: transport, Timeout: 60 * time.Second, CheckRedirect: blazeArchiveRedirect}
}

func blazeArchiveRedirect(next *http.Request, via []*http.Request) error {
	if len(via) != 1 || !trustedBlazeArchiveURL(via[0].URL, "github.com") || !archiveDownloadPath(via[0].URL.Path) {
		return errBlazeArchiveDownload
	}
	if !trustedBlazeArchiveURL(next.URL, "release-assets.githubusercontent.com") ||
		!strings.HasPrefix(next.URL.EscapedPath(), "/github-production-release-asset/1454288900/") ||
		path.Clean(next.URL.Path) != next.URL.Path {
		return errBlazeArchiveDownload
	}
	next.Header.Del("Authorization")
	next.Header.Del("Proxy-Authorization")
	next.Header.Del("Cookie")
	next.Header.Del("Referer")
	return nil
}

func trustedBlazeArchiveURL(u *url.URL, host string) bool {
	return u != nil && u.Scheme == "https" && u.Hostname() == host &&
		(u.Port() == "" || u.Port() == "443") && u.User == nil && u.Fragment == "" && u.Opaque == ""
}

func archiveDownloadPath(path string) bool {
	const prefix = "/" + blazeArchiveRepository + "/releases/download/"
	const suffix = "/" + blazeArchiveAssetName
	trimmed, prefixed := strings.CutPrefix(path, prefix)
	tag, suffixed := strings.CutSuffix(trimmed, suffix)
	return prefixed && suffixed && strings.HasPrefix(tag, "v") && validBlazeOfficialVersion(tag[1:])
}

type blazeArchiveAssetMetadata struct {
	ID         int64  `json:"id"`
	Name       string `json:"name"`
	Size       int64  `json:"size"`
	Digest     string `json:"digest"`
	State      string `json:"state"`
	BrowserURL string `json:"browser_download_url"`
}

type blazeArchiveReleaseMetadata struct {
	ID     int64                       `json:"id"`
	Tag    string                      `json:"tag_name"`
	Draft  bool                        `json:"draft"`
	Assets []blazeArchiveAssetMetadata `json:"assets"`
}

func (r blazeArchiveReleaseRequest) metadataURL() string {
	return "https://api.github.com/repos/" + blazeArchiveRepository + "/releases/tags/" + r.Tag
}

func (r blazeArchiveReleaseRequest) downloadURL() string {
	return "https://github.com/" + blazeArchiveRepository + "/releases/download/" + r.Tag + "/" + blazeArchiveAssetName
}

func (r blazeArchiveReleaseRequest) matchesReleaseMetadata(meta blazeArchiveReleaseMetadata) bool {
	if meta.ID != r.ReleaseID || meta.Tag != r.Tag || meta.Draft || len(meta.Assets) > 100 {
		return false
	}
	seen := false
	for _, asset := range meta.Assets {
		if asset.ID != r.AssetID && asset.Name != r.AssetName {
			continue
		}
		if seen || asset.ID != r.AssetID || asset.Name != r.AssetName || asset.Size != r.AssetSize ||
			asset.Digest != r.ArchiveDigest || asset.State != "uploaded" || asset.BrowserURL != r.downloadURL() {
			return false
		}
		seen = true
	}
	return seen
}

func blazeArchiveGET(ctx context.Context, c *http.Client, address, accept string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, errBlazeArchiveDownload
	}
	req.Header.Set("Accept", accept)
	req.Header.Set("User-Agent", "WayLane-Node")
	res, err := c.Do(req)
	if err != nil {
		return nil, errBlazeArchiveDownload
	}
	if res.StatusCode != http.StatusOK || res.Header.Get("Content-Encoding") != "" {
		_ = res.Body.Close()
		return nil, errBlazeArchiveDownload
	}
	return res, nil
}

func blazeVerifyArchiveMetadata(ctx context.Context, c *http.Client, rel blazeArchiveReleaseRequest) error {
	res, err := blazeArchiveGET(ctx, c, rel.metadataURL(), "application/vnd.github+json")
	if err != nil {
		return err
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, blazeArchiveMetadataLimit+1))
	var meta blazeArchiveReleaseMetadata
	if err != nil || len(data) > blazeArchiveMetadataLimit || json.Unmarshal(data, &meta) != nil || !rel.matchesReleaseMetadata(meta) {
		return errBlazeArchiveDownload
	}
	return nil
}

func openBlazeArchiveRelease(ctx context.Context, c *http.Client, rel blazeArchiveReleaseRequest) (io.ReadCloser, error) {
	if !rel.valid() {
		return nil, errBlazeArchiveDownload
	}
	if err := blazeVerifyArchiveMetadata(ctx, c, rel); err != nil {
		return nil, err
	}
	res, err := blazeArchiveGET(ctx, c, rel.downloadURL(), "application/octet-stream")
	if err != nil {
		return nil, err
	}
	if res.ContentLength >= 0 && res.ContentLength != rel.AssetSize {
		_ = res.Body.Close()
		return nil, errBlazeArchiveDownload
	}
	return res.Body, nil
}
