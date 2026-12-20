package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"
)

type registryRoundTrip func(*http.Request) (*http.Response, error)

func (f registryRoundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestGHCRScopedPull(t *testing.T) {
	raw, err := os.ReadFile("../../shared/contracts/ghcr-pull.json")
	var contract struct {
		Agent, Node, Path, Success           string
		ValidTokens, InvalidTokens, Failures []string
	}
	if err != nil || json.Unmarshal(raw, &contract) != nil || len(contract.ValidTokens) == 0 || len(contract.Failures) == 0 {
		t.Fatal("invalid shared GHCR pull fixture")
	}
	for _, token := range contract.ValidTokens {
		if !validPullToken(token) {
			t.Fatal("invalid grant validation")
		}
	}
	for _, token := range append(contract.InvalidTokens, strings.Repeat("a", 2049)) {
		if validPullToken(token) {
			t.Fatal("accepted malformed grant")
		}
	}
	repo := contract.Agent
	digest := "sha256:" + strings.Repeat("a", 64)
	image := repo + "@" + digest
	ticket := contract.ValidTokens[0]
	if !validPullTarget(image) || validPullTarget(contract.Node+"@"+digest) || validPullTarget("ghcr.io/third/party@"+digest) || validPullTarget(repo+":latest") {
		t.Fatal("unapproved pull target")
	}
	if (registryPullCredential{Repository: "ghcr.io/third/party", RegistryToken: ticket}).validGrant() {
		t.Fatal("cross-repository grant")
	}
	if (registryPullCredential{Repository: ghcrNodeRepository, RegistryToken: ticket, Username: "test", Password: "test"}).validGrant() {
		t.Fatal("mixed grant")
	}
	body := contract.Success
	mock := registryRoundTrip(func(r *http.Request) (*http.Response, error) {
		if r.Method != "POST" || r.URL.Path != contract.Path || r.URL.Query().Get("fromImage") != repo || r.URL.Query().Get("tag") != digest || strings.Contains(r.URL.String(), ticket) {
			t.Fatal("incorrect pull request")
		}
		raw, err := base64.URLEncoding.DecodeString(r.Header.Get("X-Registry-Auth"))
		var fields map[string]string
		if err != nil || json.Unmarshal(raw, &fields) != nil || len(fields) != 2 || fields["registrytoken"] != ticket || fields["serveraddress"] != "ghcr.io" {
			t.Fatal("incorrect registry authorization")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	if err := requestGrantedPull(context.Background(), mock, image, ticket); err != nil {
		t.Fatal(err)
	}
	for _, body = range contract.Failures {
		if err := requestGrantedPull(context.Background(), mock, image, ticket); err == nil || strings.Contains(err.Error(), ticket) {
			t.Fatal("unsafe or missing failure")
		}
	}
}
