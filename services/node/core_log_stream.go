package main

import (
	"bytes"
	"context"
	"encoding/json"
	"os/exec"
	"strings"
	"sync"
	"time"
)

// Only the driver that verified the generation and container ownership sets the target.
type logTargetKey struct{}
type logTarget struct{ container string }
type logSubscription struct{ cancel context.CancelFunc }

func (s *logSubscription) stop() {
	if s.cancel != nil {
		s.cancel()
		s.cancel = nil
	}
}

func (s *logSubscription) start(ctx context.Context, target logTarget, msg *controlEnvelope, send func(*controlEnvelope) error) {
	request := msg.Payload.GetFields()["request"].GetStructValue()
	if !request.GetFields()["follow"].GetBoolValue() || !blazeDockerID.MatchString(target.container) {
		return
	}
	s.stop()
	work, cancel := context.WithTimeout(ctx, 100*time.Second)
	s.cancel = cancel
	go func() {
		defer cancel()
		followContainer(work, target.container, msg, send)
	}()
}

// Retain complete recent lines only. Never copy untrusted Docker output into
// a receipt. Include specific startup and failure events for the log viewer.
type logWindow struct {
	mu    sync.Mutex
	data  []byte
	dirty bool
}

func (w *logWindow) Write(chunk []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.data = append(w.data, chunk...)
	if len(w.data) > 128*1024 {
		w.data = w.data[len(w.data)-128*1024:]
		if i := bytes.IndexByte(w.data, '\n'); i >= 0 {
			w.data = w.data[i+1:]
		} else {
			w.data = nil
		}
	}
	w.dirty = true
	return len(chunk), nil
}

func (w *logWindow) snapshot() []any {
	w.mu.Lock()
	defer w.mu.Unlock()
	if !w.dirty {
		return nil
	}
	end := bytes.LastIndexByte(w.data, '\n')
	if end < 0 {
		return nil
	}
	w.dirty = false
	lines := strings.Split(string(w.data[:end]), "\n")
	lines = lines[max(0, len(lines)-60):]
	events := []any{}
	for _, line := range lines {
		rows := parseCoreLog(line)
		if len(rows) == 0 {
			continue
		}
		event := rows[0].(map[string]any)
		if kind := coreLogKind(line); kind != "" {
			event["event"] = kind
		}
		events = append(events, event)
	}
	return events
}

func coreLogKind(line string) string {
	line = strings.ToLower(line)
	for _, pattern := range []struct{ phrase, kind string }{
		{"using custom thread count", "threads"}, {"starting clash api controller", "management"},
		{"starting vless tcp server", "vless"}, {"starting socks tcp server", "socks"},
		{"servers ready", "ready"}, {"connection refused", "refused"},
		{"address already in use", "port_busy"}, {"permission denied", "denied"},
		{"network is unreachable", "unreachable"}, {"failed to resolve", "dns_failed"},
		{"handshake failed", "handshake_failed"}, {"connection reset", "connection_reset"},
		{"configuration valid", "config_valid"}, {"reading config", "config_read"},
		{"shutting down", "stopping"}, {"configuration reloaded", "reloaded"},
	} {
		if strings.Contains(line, pattern.phrase) {
			return pattern.kind
		}
	}
	return ""
}

func followContainer(ctx context.Context, id string, msg *controlEnvelope, send func(*controlEnvelope) error) {
	cmd := exec.CommandContext(ctx, "docker", "--host", "unix:///run/user/1000/docker.sock", "logs", "--timestamps", "--tail", "60", "--follow", id)
	window := &logWindow{}
	cmd.Stdout, cmd.Stderr = window, window
	if cmd.Start() != nil {
		return
	}
	defer func() { _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	var previous string
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			events := window.snapshot()
			if events == nil {
				continue
			}
			raw, _ := json.Marshal(events)
			if string(raw) == previous {
				continue
			}
			previous = string(raw)
			payload := map[string]any{"operation_id": msg.Payload.GetFields()["operation_id"].GetStringValue(), "events": events}
			result, err := newControlMessage(msg.NodeUUID, "core_command_result", msg.CoreID, msg.Generation, payload)
			if err != nil {
				return
			}
			result.Operation, result.Status = "logs", "ok"
			if send(result) != nil {
				return
			}
		}
	}
}
