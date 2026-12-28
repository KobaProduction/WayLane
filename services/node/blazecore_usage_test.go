package main

import "testing"

func TestScopedUsageExactAndNegotiated(t *testing.T) {
	expiry := uint64(2000000000)
	rows := scopeCounters([]blazeSubjectSnapshot{
		{Subject: "subject", Upload: "9007199254740993", Download: "7", ExpiresAt: &expiry},
		{Subject: "no-lease"},
	})
	if len(rows) != 1 || rows[0].([]any)[1] != "9007199254740993" {
		t.Fatal("counter precision or lease lost")
	}
	entry := map[string]any{"revision": "3", "usage": rows}
	omitScopeUsage(map[string]any{"scopes": map[string]any{"test": entry}})
	if _, present := entry["usage"]; present || entry["revision"] != "3" {
		t.Fatal("unexpected legacy wire shape")
	}
}
