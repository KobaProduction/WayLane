package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"testing"
)

func archiveLegacySeedFixture(t *testing.T) ([]byte, string, string) {
	t.Helper()
	if !filepath.IsAbs(blazeContainerSocketDir) {
		t.Skip("Core private path uses the Linux child filesystem")
	}
	current, fresh := strings.Repeat("a", 64), strings.Repeat("b", 64)
	seed, err := blazeManagedConfig(blazeContainerSocketDir, current)
	if err != nil {
		t.Fatal("cannot construct the legacy fixture")
	}
	return seed, current, fresh
}

func TestMigrateBlazeArchiveLegacySeedExactPrivateV1Equivalent(t *testing.T) {
	seed, current, fresh := archiveLegacySeedFixture(t)
	reordered := bytes.Replace(
		seed,
		[]byte(`"name":"waylane-blazecore-pilot","path":"/run/waylane-blazecore/proxy.sock"`),
		[]byte(`"path":"/run/waylane-blazecore/proxy.sock","name":"waylane-blazecore-pilot"`),
		1,
	)
	if bytes.Equal(seed, reordered) {
		t.Fatal("fixture must change object key order")
	}
	var formatted bytes.Buffer
	if err := json.Indent(&formatted, reordered, "", "  "); err != nil {
		t.Fatal("cannot indent the legacy fixture")
	}
	want, err := blazeManagedDocumentConfig(blazeContainerSocketDir, fresh)
	if err != nil {
		t.Fatal("cannot construct the expected v1 fixture")
	}
	got, err := migrateBlazeArchiveLegacySeed(formatted.Bytes(), current, fresh, true)
	if err != nil || !bytes.Equal(got, want) || bytes.Contains(got, []byte(current)) {
		t.Fatal("known default did not produce the exact v1 configuration with only the staged bearer")
	}
}

func TestMigrateBlazeArchiveLegacySeedLeavesIneligibleConfigUntouched(t *testing.T) {
	seed, current, fresh := archiveLegacySeedFixture(t)
	alter := func(old, new string) []byte {
		t.Helper()
		value := bytes.Replace(seed, []byte(old), []byte(new), 1)
		if bytes.Equal(seed, value) {
			t.Fatal("invalid fixture did not alter the legacy default")
		}
		return value
	}
	cases := []struct {
		name      string
		config    []byte
		bearer    string
		newBearer string
		unbound   bool
	}{
		{"not-proven-unbound", seed, current, fresh, false},
		{"wrong-current-bearer", seed, fresh, current, true},
		{"invalid-current-bearer", seed, "invalid", fresh, true},
		{"invalid-staged-bearer", seed, current, "invalid", true},
		{"stale-staged-bearer", seed, current, current, true},
		{"changed-socket", alter("vless.sock", "different.sock"), current, fresh, true},
		{"unknown-field", alter(`"udp_enabled":false`, `"udp_enabled":false,"extra":false`), current, fresh, true},
		{"different-managed-semantics", alter(`"managed_users":true`, `"managed_users":false`), current, fresh, true},
		{"escaped-duplicate-field", alter(`"udp_enabled":false`, `"udp_enabled":false,"\u0075dp_enabled":false`), current, fresh, true},
		{"trailing-document", []byte(string(seed) + "{}"), current, fresh, true},
		{"oversize", []byte(string(seed) + strings.Repeat(" ", maxBlazeArchiveSeedBytes)), current, fresh, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			original := bytes.Clone(tc.config)
			got, err := migrateBlazeArchiveLegacySeed(tc.config, tc.bearer, tc.newBearer, tc.unbound)
			if got != nil || !errors.Is(err, errBlazeArchiveLegacySeed) || !bytes.Equal(tc.config, original) {
				t.Fatal("ineligible config must be refused without mutation or passing probe data")
			}
		})
	}
}
