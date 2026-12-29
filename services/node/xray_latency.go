package main

import (
	"context"
	"encoding/json"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"time"
)

// Run the deployed outbounds in the same pinned image without adding routes
// or listeners to the serving Xray. Every probe has its own private Unix socket.
func xrayLatencyConfig(raw []byte, tags []string) ([]byte, map[string]string, error) {
	var config struct {
		Outbounds []json.RawMessage `json:"outbounds"`
		DNS       json.RawMessage   `json:"dns"`
	}
	if json.Unmarshal(raw, &config) != nil {
		return nil, nil, errCoreCommand
	}
	available := map[string]bool{}
	for _, outbound := range config.Outbounds {
		var item struct {
			Tag string `json:"tag"`
		}
		if json.Unmarshal(outbound, &item) != nil {
			return nil, nil, errCoreCommand
		}
		available[item.Tag] = true
	}
	sockets := map[string]string{}
	var inbounds, rules []any
	for i, tag := range tags {
		if !available[tag] {
			continue
		}
		name := "probe-" + strconv.Itoa(i)
		sockets[tag] = name + ".sock"
		inbounds = append(inbounds, map[string]any{
			"tag": name, "listen": "/probe/" + sockets[tag], "protocol": "dokodemo-door",
			"settings": map[string]any{"address": latencyHost, "port": 443, "network": "tcp"},
		})
		rules = append(rules, map[string]any{"type": "field", "inboundTag": []string{name}, "outboundTag": tag})
	}
	test := map[string]any{"inbounds": inbounds, "outbounds": config.Outbounds, "routing": map[string]any{"rules": rules}, "log": map[string]string{"loglevel": "none"}}
	if config.DNS != nil {
		test["dns"] = config.DNS
	}
	data, err := json.Marshal(test)
	return data, sockets, err
}

func (d *xrayCoreDriver) latencySource(ctx context.Context, r xrayReleaseRuntime, generation int) (string, []byte, error) {
	if !d.mu.TryLock() {
		return "", nil, errCoreCommand
	}
	defer d.mu.Unlock()
	state, err := readXrayState(d.stateDir)
	if err != nil || state.Generation != generation || state.Status != "running" || d.xrayReleaseMutationFenced() {
		return "", nil, errCoreCommand
	}
	image, err := state.imageForVersion(state.ImageVersion)
	if err != nil {
		return "", nil, err
	}
	child, err := r.inspect(ctx, xrayChildName)
	if err != nil || child == nil || !child.Running || child.Reference != image {
		return "", nil, errCoreCommand
	}
	path, err := privateXrayFile(d.stateDir, "config.json")
	if err != nil {
		return "", nil, err
	}
	raw, err := os.ReadFile(path)
	return child.ImageID, raw, err
}

func (d *xrayCoreDriver) startLatencyRuntime(ctx context.Context, generation int, tags []string) (func(context.Context, string) int, func(), error) {
	r := xrayReleaseRuntime{dir: d.stateDir, socket: d.socket}
	image, raw, err := d.latencySource(ctx, r, generation)
	if err != nil {
		return nil, nil, err
	}
	config, sockets, err := xrayLatencyConfig(raw, tags)
	if err != nil {
		return nil, nil, err
	}
	if len(sockets) == 0 {
		return func(context.Context, string) int { return 0 }, func() {}, nil
	}
	dir, err := os.MkdirTemp(d.stateDir, "latency-")
	if err != nil {
		return nil, nil, err
	}
	name := "waylane-" + filepath.Base(dir)
	cleanup := func() {
		// Leave a failed cleanup visible to the recovery pass.
		if err := r.removeLatencyProbe(context.Background(), dir); err != nil {
			log.Print("Xray probe cleanup deferred")
		}
	}
	if err = writePrivateFile(filepath.Join(dir, "config.json"), config); err != nil {
		_ = os.RemoveAll(dir)
		return nil, nil, err
	}
	args := append([]string{"run", "--rm", "-d", "--name", name, "--label", latencyLabel + "=" + filepath.Base(dir), "--network", "host"}, xrayReleaseFlags()...)
	args = append(args, "--mount", "type=bind,source="+dir+",target=/probe", image, "run", "-config", "/probe/config.json")
	if _, err = r.docker(ctx, 8*time.Second, args...); err != nil {
		cleanup()
		return nil, nil, err
	}
	probe := func(work context.Context, tag string) int {
		if sockets[tag] == "" {
			return 0
		}
		return xraySocketDelay(work, filepath.Join(dir, sockets[tag]))
	}
	return probe, cleanup, nil
}

func xraySocketDelay(ctx context.Context, socket string) int {
	ready := time.NewTicker(25 * time.Millisecond)
	defer ready.Stop()
	for {
		if info, err := os.Lstat(socket); err == nil && info.Mode()&os.ModeSocket != 0 {
			break
		}
		select {
		case <-ctx.Done():
			return 0
		case <-ready.C:
		}
	}
	transport := &http.Transport{DisableKeepAlives: true, DialContext: func(c context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(c, "unix", socket)
	}}
	defer transport.CloseIdleConnections()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, latencyURL, nil)
	if err != nil {
		return 0
	}
	start := time.Now()
	res, err := transport.RoundTrip(req)
	if err != nil {
		return 0
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusNoContent {
		return 0
	}
	return max(1, int(time.Since(start).Milliseconds()))
}
