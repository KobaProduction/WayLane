package main

import (
	"context"
	"encoding/json"
	"net/netip"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const connectionCapability = "core.connections.v1"

type connectionReader interface {
	connections(context.Context) (int, map[string]any)
}

// Independent from the heartbeat and billing counters. A failed read is never
// reported as an empty list: the panel expires the last observation instead.
func reportConnections(ctx context.Context, node string, drivers map[string]coreDriver, send func(*controlEnvelope) error) {
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()
	for {
		for engine, driver := range drivers {
			reader, ok := driver.(connectionReader)
			if !ok {
				continue
			}
			work, cancel := context.WithTimeout(ctx, 4*time.Second)
			generation, payload := reader.connections(work)
			cancel()
			if generation < 1 || payload == nil || ctx.Err() != nil {
				continue
			}
			msg, err := newControlMessage(node, "core_connections", engine, uint64(generation), payload)
			if err == nil && send(msg) != nil {
				return
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (d *blazeCoreDriver) connections(ctx context.Context) (int, map[string]any) {
	if !d.mu.TryLock() {
		return 0, nil
	}
	defer d.mu.Unlock()
	state, m, err := d.accessTarget(ctx)
	if err != nil {
		return 0, nil
	}
	runtime, err := m.Runtime(ctx)
	if err != nil {
		return 0, nil
	}
	names, tagged, err := d.scopeNames(state)
	if err != nil {
		return 0, nil
	}
	var rows []any
	if !tagged {
		snapshot, err := m.Access(ctx)
		if err != nil || runtime.Epoch != snapshot.Epoch {
			return 0, nil
		}
		rows = activeBlazeSessions(snapshot, "")
	} else {
		for _, tag := range names {
			snapshot, err := m.scopeSnapshot(ctx, tag, runtime)
			if err != nil {
				return 0, nil
			}
			rows = append(rows, activeBlazeSessions(snapshot, tag)...)
			if len(rows) > 4096 {
				return 0, nil
			}
		}
	}
	return state.AppliedGeneration, map[string]any{"online": rows}
}

// Clash /connections has no authenticated subject. Never infer one by
// correlating source addresses, timestamps, or counters.
func activeBlazeSessions(snapshot blazeAccessSnapshot, tag string) []any {
	var rows []any
	for _, subject := range snapshot.Subjects {
		if subject.ActiveSessions == 0 || subject.ActiveSessions > 64 || !blazeUUID.MatchString(subject.Subject) {
			continue
		}
		rows = append(rows, map[string]any{"subscription": subject.Subject, "sessions": float64(subject.ActiveSessions), "inbound": tag})
	}
	return rows
}

func (d *xrayCoreDriver) connections(ctx context.Context) (int, map[string]any) {
	if !d.mu.TryLock() {
		return 0, nil
	}
	defer d.mu.Unlock()
	state, err := readXrayState(d.stateDir)
	if err != nil || state.Status != "running" || d.xrayReleaseMutationFenced() || d.socket != "/run/user/1000/docker.sock" {
		return 0, nil
	}
	address, err := runtimeXrayControlAddress(d.stateDir)
	if err != nil {
		return 0, nil
	}
	runtime := xrayReleaseRuntime{dir: d.stateDir, socket: d.socket}
	child, err := runtime.inspect(ctx, xrayChildName)
	if err != nil || child == nil || !child.Running || !blazeDockerID.MatchString(child.ID) {
		return 0, nil
	}
	result := map[string]any{"access": recentXrayAccess(ctx, d.socket, child.ID)}
	cmd := exec.CommandContext(ctx, "docker", "--host", "unix://"+d.socket, "exec", child.ID,
		"/usr/local/bin/xray", "api", "statsonlineiplist", "-s", xrayControlTarget(address), "-all")
	var output limitedStatsBuffer
	cmd.Stdout = &output
	if cmd.Run() == nil {
		if rows, ok := xrayOnline(output.buffer.Bytes()); ok {
			result["online"] = rows
		}
	}
	return state.Generation, result
}

func xrayOnline(raw []byte) ([]any, bool) {
	var data struct {
		Users []struct {
			Email string
			IPs   []struct {
				IP       string
				LastSeen json.RawMessage
				Legacy   json.RawMessage `json:"last_seen"`
			}
		}
	}
	if len(raw) > maxXrayStatsOutput || json.Unmarshal(raw, &data) != nil || !strings.HasPrefix(strings.TrimSpace(string(raw)), "{") {
		return nil, false
	}
	rows := []any{}
	for _, user := range data.Users {
		if !subscriptionStatsUUID.MatchString(user.Email) {
			continue
		}
		for _, entry := range user.IPs {
			addr, err := netip.ParseAddr(entry.IP)
			if err != nil || addr.Zone() != "" {
				continue
			}
			value := entry.LastSeen
			if value == nil {
				value = entry.Legacy
			}
			stamp, err := strconv.ParseInt(strings.Trim(string(value), "\""), 10, 64)
			if err != nil || stamp <= 0 {
				continue
			}
			rows = append(rows, map[string]any{"subscription": user.Email, "ip": addr.Unmap().String(), "last_seen": float64(stamp)})
			if len(rows) > 4096 {
				return nil, false
			}
		}
	}
	return rows, true
}

var accessLine = regexp.MustCompile(`\bfrom (?:tcp:|udp:)?(\S+) (accepted|rejected) (tcp|udp):\S+ .*?email: ([0-9a-f-]{36})\s*$`)

func parseXrayAccess(raw string) []any {
	rows := []any{}
	for _, line := range strings.Split(raw, "\n") {
		stamp, text, ok := strings.Cut(line, " ")
		if !ok {
			continue
		}
		fields := accessLine.FindStringSubmatch(text)
		if fields == nil || !subscriptionStatsUUID.MatchString(fields[4]) {
			continue
		}
		addr, err := netip.ParseAddrPort(fields[1])
		if err != nil || addr.Addr().Zone() != "" {
			continue
		}
		when, err := time.Parse(time.RFC3339Nano, stamp)
		if err != nil {
			continue
		}
		rows = append(rows, map[string]any{"subscription": fields[4], "ip": addr.Addr().Unmap().String(), "event": fields[2], "network": fields[3], "time": when.UTC().Format(time.RFC3339Nano)})
	}
	return rows[max(0, len(rows)-128):]
}

func recentXrayAccess(ctx context.Context, socket, id string) []any {
	cmd := exec.CommandContext(ctx, "docker", "--host", "unix://"+socket, "logs", "--timestamps", "--since", "15s", "--tail", "256", id)
	var output boundedCoreLog
	cmd.Stdout = &output
	cmd.Stderr = &output
	if cmd.Run() != nil {
		return nil
	}
	return parseXrayAccess(output.String())
}
