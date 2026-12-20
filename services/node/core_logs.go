package main

import (
	"bytes"
	"context"
	"os/exec"
	"strings"
	"time"
)

// Bound even a single pathological log line; never return Docker stderr,
// connection details, arbitrary log text, subjects or credentials.
type boundedCoreLog struct{ bytes.Buffer }

func (b *boundedCoreLog) Write(p []byte) (int, error) {
	n := len(p)
	if remaining := 128*1024 - b.Len(); remaining > 0 {
		b.Buffer.Write(p[:min(n, remaining)])
	}
	return n, nil
}

func coreContainerLogs(ctx context.Context, id string, result map[string]any) error {
	if !blazeDockerID.MatchString(id) {
		return errCoreCommand
	}
	check, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	cmd := exec.CommandContext(check, "docker", "--host", "unix:///run/user/1000/docker.sock", "logs", "--timestamps", "--tail", "60", id)
	var output boundedCoreLog
	cmd.Stdout = &output
	cmd.Stderr = &output
	if err := cmd.Run(); err != nil {
		return err
	}
	if target, ok := ctx.Value(logTargetKey{}).(*logTarget); ok {
		target.container = id
	}
	result["events"] = parseCoreLog(output.String())
	return nil
}

func parseCoreLog(raw string) []any {
	events := []any{}
	for _, line := range strings.Split(raw, "\n") {
		stamp, text, ok := strings.Cut(line, " ")
		when, err := time.Parse(time.RFC3339Nano, stamp)
		if !ok || err != nil {
			continue
		}
		text = strings.ToLower(text)
		level := "info"
		switch {
		case strings.Contains(text, "error"), strings.Contains(text, "fatal"), strings.Contains(text, "panic"):
			level = "error"
		case strings.Contains(text, "warn"):
			level = "warning"
		case strings.Contains(text, "debug"):
			level = "debug"
		}
		event := "runtime"
		for _, word := range []string{"rejected", "timeout", "failed", "accepted", "listening", "started"} {
			if strings.Contains(text, word) {
				event = word
				break
			}
		}
		events = append(events, map[string]any{"time": when.UTC().Format(time.RFC3339), "level": level, "event": event})
		if len(events) == 60 {
			break
		}
	}
	return events
}
