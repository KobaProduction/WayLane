package main

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestBlazeRuntime038(t *testing.T) {
	path := filepath.Join(t.TempDir(), "mgmt.sock")
	sock, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.Chmod(path, 0600); err != nil {
		t.Fatal(err)
	}
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"epoch":"b31c5364-524b-4ce2-8b48-89352e64e976","generation":1,"ready":true,"anti_dpi_failures":0}`))
	})}
	defer server.Close()
	go server.Serve(sock)
	m := blazeManagement{socket: path, secret: strings.Repeat("a", 64)}
	snapshot, err := m.Runtime(context.Background())
	if err != nil || !snapshot.Ready {
		t.Fatalf("v0.38 readiness: %v", err)
	}
}

func TestCoreLogWindow(t *testing.T) {
	w := &logWindow{}
	w.Write([]byte(strings.Repeat("2026-12-19T10:11:12Z error failed secret\n", 67)))
	w.Write([]byte("2026-12-19T10:11:12Z Starting Vless TCP server at /private/path\n2026-12-19T10:11:12Z Servers rea"))
	rows := w.snapshot()
	if len(rows) != 60 || rows[59].(map[string]any)["event"] != "vless" {
		t.Fatal("bad tail")
	}
	if w.snapshot() != nil {
		t.Fatal("duplicate snapshot")
	}
	w.Write([]byte("dy\n"))
	rows = w.snapshot()
	raw, _ := json.Marshal(rows)
	if rows[59].(map[string]any)["event"] != "ready" || strings.Contains(string(raw), "private") || strings.Contains(string(raw), "secret") {
		t.Fatal("unsafe or incomplete log")
	}
}
