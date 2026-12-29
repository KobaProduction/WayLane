package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestBlazeLatencyUsesManagementNamesAndPreservesOrder(t *testing.T) {
	if !blazeDriverSupported() {
		t.Skip("requires private Unix sockets")
	}
	secret, err := newBlazeSecret()
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "probe.sock")
	l, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	if err = os.Chmod(path, 0600); err != nil {
		t.Fatal(err)
	}
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if r.Header.Get("Authorization") != "Bearer "+secret || q.Get("url") != latencyURL || q.Get("timeout") != "5000" || q.Get("expected") != "204" {
			t.Error("unexpected probe request")
			w.WriteHeader(400)
			return
		}
		switch r.URL.Path {
		case "/proxies/DIRECT/delay":
			fmt.Fprint(w, `{"delay":123}`)
		case "/proxies/Edge A/delay":
			fmt.Fprint(w, `{"delay":45}`)
		default:
			w.WriteHeader(404)
		}
	})}
	go server.Serve(l)
	defer server.Close()
	m := blazeManagement{socket: path, secret: secret}
	results := measureBatch(t.Context(), []string{"direct", "unknown", "Edge A"}, 5*time.Second, func(c context.Context, tag string) int {
		return m.outboundDelay(c, tag, 5*time.Second)
	})
	if results[0] != 123.0 || results[1] != 0.0 || results[2] != 45.0 {
		t.Fatal(results)
	}
}

func TestXrayLatencyIsolatesRoutesAndIgnoresMissingTags(t *testing.T) {
	raw := []byte(`{"api":{},"inbounds":[{"port":1234}],"routing":{"rules":[{"outboundTag":"old"}]},"outbounds":[{"protocol":"blackhole","tag":"block"},{"protocol":"freedom","tag":"direct"}]}`)
	data, sockets, err := xrayLatencyConfig(raw, []string{"unknown", "direct"})
	if err != nil {
		t.Fatal(err)
	}
	var config struct {
		API      json.RawMessage
		Inbounds []struct {
			Listen, Tag string
			Port        int
		}
		Routing struct {
			Rules []struct {
				OutboundTag string
				InboundTag  []string
			}
		}
	}
	if err = json.Unmarshal(data, &config); err != nil {
		t.Fatal(err)
	}
	if config.API != nil || len(sockets) != 1 || sockets["direct"] == "" || len(config.Inbounds) != 1 || len(config.Routing.Rules) != 1 {
		t.Fatal("unexpected probe surface")
	}
	inbound, rule := config.Inbounds[0], config.Routing.Rules[0]
	if inbound.Port != 0 || inbound.Listen != "/probe/"+sockets["direct"] || rule.OutboundTag != "direct" || len(rule.InboundTag) != 1 || rule.InboundTag[0] != inbound.Tag {
		t.Fatal("wrong probe route")
	}
}
