package main

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"google.golang.org/protobuf/types/known/structpb"
)

func TestBlazeScopedSyncRequiresTagGenerationAndProfile(t *testing.T) {
	now := time.Now()
	msg := blazeSyncTestMessage(t, 1, blazeAccessSnapshot{Epoch: testSubjectB, Revision: 3}, nil)
	fields := msg.Payload.Fields
	fields["inbound"] = structpb.NewStringValue("blue")
	fields["runtime_generation"] = structpb.NewStringValue("7")
	if _, _, err := decodeBlazeSync(msg, now); err == nil {
		t.Fatal("unbound sync")
	}
	fields["profile_revision"] = structpb.NewStringValue("1")
	fields["sync_id"] = structpb.NewStringValue(testSubjectA)
	prior, _, err := decodeBlazeSync(msg, now)
	if err != nil || prior.Tag != "blue" || prior.Generation != 7 {
		t.Fatal(err)
	}
	for _, tag := range []string{"", "..", "red/blue", "waylane-blazecore-managed", "bad tag"} {
		fields["inbound"] = structpb.NewStringValue(tag)
		if _, _, err = decodeBlazeSync(msg, now); err == nil {
			t.Fatal("unexpected scope", tag)
		}
	}
}

func TestBlazeScopedReceiptBoundToExactListener(t *testing.T) {
	path := filepath.Join(t.TempDir(), "s")
	ln, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	if err = os.Chmod(path, 0600); err != nil {
		t.Fatal(err)
	}
	secret, err := newBlazeSecret()
	if err != nil {
		t.Fatal(err)
	}
	server := &http.Server{ReadHeaderTimeout: time.Second, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+secret || r.Method != "POST" {
			w.WriteHeader(403)
			return
		}
		var body struct {
			Generation uint64
			Revision   uint64
			Change     struct {
				Op     string
				Grants []blazeGrant
			}
		}
		if json.NewDecoder(r.Body).Decode(&body) != nil || body.Generation != 9 || body.Revision != 2 || body.Change.Op != "replace" || body.Change.Grants == nil {
			w.WriteHeader(400)
			return
		}
		if r.URL.Path != "/v1/inbound-access/red" && r.URL.Path != "/v1/inbound-access/blue" {
			w.WriteHeader(404)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"epoch": testSubjectA, "revision": 3, "generation": 9, "replay": false, "tag": "blue"})
	})}
	defer server.Close()
	go server.Serve(ln)
	m := blazeManagement{socket: path, secret: secret}
	previous := blazeAccessSnapshot{Epoch: testSubjectA, Revision: 2, Generation: 9, Tag: "red"}
	if err = m.replaceScope(context.Background(), previous, []blazeGrant{}); err == nil {
		t.Fatal("cross-tag receipt accepted")
	}
	previous.Tag = "blue"
	if err = m.replaceScope(context.Background(), previous, []blazeGrant{}); err != nil {
		t.Fatal(err)
	}
}

func TestBlazeTaggedSeedIsNodeOwned(t *testing.T) {
	if taggedRelease("0.34") || !taggedRelease("0.35") {
		t.Fatal("wrong version boundary")
	}
	raw, err := taggedDocument([]byte(blazeManagedDocumentConfigJSON))
	if err != nil {
		t.Fatal(err)
	}
	names, tagged, err := managedScopes(raw)
	if err != nil || !tagged || len(names) != 0 {
		t.Fatal("private listener exposed", err)
	}
}

func TestBlazeRealityScope(t *testing.T) {
	leaf := map[string]any{"type": "vless", "managed_users": true, "udp_enabled": true}
	target := map[string]any{"protocol": leaf}
	targets := map[string]any{"example.org": target}
	tls := map[string]any{"type": "tls", "reality_targets": targets}
	listener := map[string]any{"listen": "127.0.0.1:29443", "protocol": tls}
	data, _ := json.Marshal(map[string]any{"managed_access": "tagged", "inbounds": map[string]any{"edge": listener}})
	tags, tagged, err := managedScopes(data)
	if !documentListener(listener, map[string]bool{}, nil) || err != nil || !tagged || len(tags) != 1 || tags[0] != "edge" {
		t.Fatal("missing REALITY scope", tags, err)
	}
	for _, invalid := range []map[string]any{leaf, target, targets} {
		invalid["unexpected"] = map[string]any{"managed_users": true}
		if documentListener(listener, map[string]bool{}, nil) {
			t.Fatal("accepted nested managed users")
		}
		delete(invalid, "unexpected")
	}
	leaf["user_id"] = testSubjectA
	if documentListener(listener, map[string]bool{}, nil) {
		t.Fatal("mixed managed and static access")
	}
}

func TestBlazeSingleScopeCannotUseNodeWideGroup(t *testing.T) {
	base := filepath.Join(t.TempDir(), "state")
	if err := os.Mkdir(base, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(base, "config"), 0700); err != nil {
		t.Fatal(err)
	}
	seed := []byte(blazeManagedDocumentConfigJSON)
	path := filepath.Join(base, "config", "config.json")
	if err := writeBlazePrivate(path, seed); err != nil {
		t.Fatal(err)
	}
	candidate := []byte(`{"version":1,"inbounds":{"blue":{"protocol":{"type":"xhttp","protocol":{"type":"vless","managed_users":true}}}}}`)
	if _, err := preserveManagedAccess(base, candidate); err != errBlazeUnsupported {
		t.Fatal("accepted unscoped listener", err)
	}
	tagged, err := taggedDocument(seed)
	if err != nil || writeBlazePrivate(path, tagged) != nil {
		t.Fatal("bad seed")
	}
	m := blazeManagement{}
	if _, err = m.checkedDocument(context.Background(), base, seed, true); err != errBlazeUnsupported {
		t.Fatal("accepted global ports", err)
	}
	if _, err = m.checkedDocument(context.Background(), base, candidate, false); err != errBlazeUnsupported {
		t.Fatal("accepted unconfirmed mode", err)
	}
}
