package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

// A pull grant belongs to one package. Never put it in Docker config, argv or logs.
var grantSyntax = regexp.MustCompile(`^[a-zA-Z0-9._~+/-]+={0,2}$`)
var errRegistryPull = errors.New("private registry pull failed")

func validPullToken(token string) bool {
	return len(token) <= 2048 && grantSyntax.MatchString(token)
}

func (c registryPullCredential) validGrant() bool {
	return c.RegistryToken == "" || (c.Repository == ghcrNodeRepository && c.Username == "" &&
		c.Password == "" && validPullToken(c.RegistryToken))
}

func pullWithGrant(ctx context.Context, socket, image, token string) error {
	if socket != "/run/user/1000/docker.sock" || !validPullTarget(image) || !validPullToken(token) {
		return errRegistryPull
	}
	work, cancel := context.WithTimeout(ctx, 120*time.Second)
	defer cancel()
	transport := &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", socket)
	}}
	defer transport.CloseIdleConnections()
	return requestGrantedPull(work, transport, image, token)
}

func requestGrantedPull(ctx context.Context, transport http.RoundTripper, image, token string) error {
	repo, digest, _ := strings.Cut(image, "@")
	params := url.Values{"fromImage": {repo}, "tag": {digest}}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://docker/v1.48/images/create?"+params.Encode(), nil)
	if err != nil {
		return errRegistryPull
	}
	auth, _ := json.Marshal(map[string]string{"serveraddress": "ghcr.io", "registrytoken": token})
	req.Header.Set("X-Registry-Auth", base64.URLEncoding.EncodeToString(auth))
	res, err := transport.RoundTrip(req)
	if err != nil {
		return errRegistryPull
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return errRegistryPull
	}
	decoder := json.NewDecoder(res.Body)
	seen := false
	for {
		var event struct {
			Error  string          `json:"error"`
			Detail json.RawMessage `json:"errorDetail"`
			Status string          `json:"status"`
		}
		err = decoder.Decode(&event)
		if err == io.EOF && seen {
			return nil
		}
		if err != nil || event.Error != "" || len(event.Detail) > 0 {
			return errRegistryPull
		}
		if event.Status != "" {
			seen = true
		}
	}
}

func validPullTarget(image string) bool { return blazeOfficialImageRE.MatchString(image) }

type blazeGrantKey struct{}
