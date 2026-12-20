package main

import (
	"encoding/json"
	"strings"
	"testing"
)

const connectionUUID = "11223344-2233-4455-8899-aabbccddeeff"

func TestConnectionSnapshots(t *testing.T) {
	for _, key := range []string{"lastSeen", "last_seen"} {
		rows, ok := xrayOnline([]byte(`{"users":[{"email":"` + connectionUUID + `","ips":[{"ip":"2001:db8::1","` + key + `":"1720000000"}]},{"email":"private@example.com","ips":[{"ip":"127.0.0.1","lastSeen":42}]}]}`))
		if !ok || len(rows) != 1 || rows[0].(map[string]any)["ip"] != "2001:db8::1" {
			t.Fatal(rows)
		}
	}
	if _, ok := xrayOnline([]byte("unavailable")); ok {
		t.Fatal("failed command is not an empty snapshot")
	}
	rows := activeBlazeSessions(blazeAccessSnapshot{Subjects: []blazeSubjectSnapshot{{Subject: connectionUUID, ActiveSessions: 2}, {Subject: "bad", ActiveSessions: 1}, {Subject: connectionUUID}}}, "main")
	if len(rows) != 1 || rows[0].(map[string]any)["sessions"] != float64(2) {
		t.Fatal(rows)
	}
}
func TestConnectionAccessAllowlist(t *testing.T) {
	line := "2026-02-01T10:00:00Z from 192.0.2.3:1234 accepted tcp:example.com:443 [in -> secret] email: " + connectionUUID
	rows := parseXrayAccess(line + "\n" + line + "-invalid")
	raw, _ := json.Marshal(rows)
	if len(rows) != 1 || strings.Contains(string(raw), "example") || strings.Contains(string(raw), "secret") {
		t.Fatal(string(raw))
	}
}
