package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

// Use the same verified local Xray executable as the backend data-plane QA.
// No external network or real subscription credentials are used.
func TestMaterializedXrayReportsRealTrafficWithoutReset(t *testing.T) {
	binary := os.Getenv("WAYLANE_QA_XRAY_BINARY")
	if binary == "" {
		t.Skip("verified local Xray binary required for data-plane acceptance")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	finish := make(chan struct{})
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		_, _ = io.WriteString(w, "waylane-stats-acceptance")
		w.(http.Flusher).Flush()
		select {
		case <-finish:
		case <-req.Context().Done():
		case <-ctx.Done():
		}
	}))
	defer origin.Close()
	originPort := origin.Listener.Addr().(*net.TCPAddr).Port
	ports := make([]int, 2)
	reserved := make([]net.Listener, 2)
	for i := range ports {
		l, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = l.Close() })
		reserved[i] = l
		ports[i] = l.Addr().(*net.TCPAddr).Port
	}
	for _, l := range reserved {
		_ = l.Close()
	}
	serverPort, proxyPort := ports[0], ports[1]
	const uid = "11111111-1111-4111-8111-111111111111"
	serverRaw := json.RawMessage(fmt.Sprintf(`{"log":{"loglevel":"warning"},"inbounds":[{"tag":"qa","listen":"127.0.0.1","port":%d,"protocol":"vless","settings":{"clients":[{"id":"%s","email":"%s"}],"decryption":"none"},"streamSettings":{"network":"tcp","security":"none"}}],"outbounds":[{"tag":"blocked","protocol":"blackhole"},{"tag":"direct","protocol":"freedom","settings":{"finalRules":[{"action":"allow","network":"tcp","ip":["127.0.0.1/32"],"port":"%d"}]}}],"routing":{"rules":[{"type":"field","ip":["127.0.0.1/32"],"port":"%d","outboundTag":"direct"}]}}`, serverPort, uid, uid, originPort, originPort))
	materialized, err := injectXrayControlAPI(serverRaw, xrayControlSocket)
	if err != nil {
		t.Fatal(err)
	}
	var server map[string]any
	if err := json.Unmarshal(materialized, &server); err != nil {
		t.Fatal(err)
	}
	api := server["api"].(map[string]any)
	if api["listen"] != xrayControlSocket {
		t.Fatal("materialization did not use private Unix socket")
	}
	// The real container owns a private tmpfs. The unprivileged integration
	// test uses an equally private temporary directory on its test host.
	work := t.TempDir()
	statsSocket := filepath.Join(work, "control.sock")
	api["listen"] = statsSocket
	statsAddress := "unix:" + statsSocket
	materialized, err = json.Marshal(server)
	if err != nil {
		t.Fatal(err)
	}
	clientRaw := []byte(fmt.Sprintf(`{"log":{"loglevel":"warning"},"inbounds":[{"listen":"127.0.0.1","port":%d,"protocol":"http","settings":{}}],"outbounds":[{"sendThrough":"127.0.0.2","protocol":"vless","settings":{"vnext":[{"address":"127.0.0.1","port":%d,"users":[{"id":"%s","encryption":"none"}]}]},"streamSettings":{"network":"tcp","security":"none"}}]}`, proxyPort, serverPort, uid))
	start := func(name string, raw []byte, port int) {
		t.Helper()
		file := filepath.Join(work, name+".json")
		if err := os.WriteFile(file, raw, 0600); err != nil {
			t.Fatal(err)
		}
		cmd := exec.CommandContext(ctx, binary, "run", "-config", file)
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
		address := net.JoinHostPort("127.0.0.1", strconv.Itoa(port))
		deadline := time.Now().Add(5 * time.Second)
		for time.Now().Before(deadline) {
			conn, err := net.DialTimeout("tcp", address, 150*time.Millisecond)
			if err == nil {
				_ = conn.Close()
				return
			}
			time.Sleep(50 * time.Millisecond)
		}
		t.Fatal("local Xray did not become ready:", name)
	}
	start("server", materialized, serverPort)
	start("client", clientRaw, proxyPort)
	proxy, err := url.Parse(fmt.Sprintf("http://127.0.0.1:%d", proxyPort))
	if err != nil {
		t.Fatal(err)
	}
	transport := &http.Transport{Proxy: http.ProxyURL(proxy), DisableKeepAlives: true}
	defer transport.CloseIdleConnections()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, origin.URL, nil)
	if err != nil {
		t.Fatal(err)
	}
	response, err := (&http.Client{Transport: transport, Timeout: 5 * time.Second}).Do(req)
	if err != nil {
		t.Fatal(err)
	}
	// 127.0.0.1 is deliberately excluded from the core's online map.
	online, queryErr := exec.CommandContext(ctx, binary, "api", "statsonlineiplist", "-s", statsAddress, "-all").Output()
	close(finish)
	rows, ok := xrayOnline(online)
	if queryErr != nil || !ok || len(rows) != 1 || rows[0].(map[string]any)["subscription"] != uid ||
		rows[0].(map[string]any)["ip"] != "127.0.0.2" {
		t.Errorf("unexpected active client from private stats service: %v %s", queryErr, online)
	}
	body, err := io.ReadAll(response.Body)
	_ = response.Body.Close()
	if err != nil || response.StatusCode != 200 || string(body) != "waylane-stats-acceptance" {
		t.Fatalf("loopback VPN request failed: HTTP %d, %v", response.StatusCode, err)
	}
	query := func() xrayTrafficSample {
		t.Helper()
		output, err := exec.CommandContext(ctx, binary, "api", "statsquery", "-s", statsAddress, "-pattern", "user>>>", "-reset=false").Output()
		if err != nil {
			t.Fatal("private StatsService query failed", err)
		}
		samples, err := parseXrayTrafficStats(output)
		if err != nil || len(samples) != 1 || samples[0].SubscriptionUUID != uid {
			t.Fatalf("canonical counter attribution missing: %v", err)
		}
		return samples[0]
	}
	first, second := query(), query()
	if first.Uplink == 0 || first.Downlink == 0 || second.Uplink < first.Uplink || second.Downlink < first.Downlink {
		t.Fatal("real traffic counters missing or reset")
	}
	t.Log("real local VPN traffic and cumulative UUID counters verified")
}
