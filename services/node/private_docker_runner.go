package main

import (
	"context"
	"errors"
	"os/exec"
	"strings"
)

// privateDockerRunner only reaches the Agent-owned rootless Docker socket.
type privateDockerRunner struct{ socket string }

func (r privateDockerRunner) Run(ctx context.Context, args ...string) (string, error) {
	if r.socket != "/run/user/1000/docker.sock" {
		return "", errors.New("private Docker socket required")
	}
	argv := append([]string{"--host", "unix://" + r.socket}, args...)
	cmd := exec.CommandContext(ctx, "docker", argv...)
	raw, err := cmd.Output()
	if err != nil {
		return "", errors.New("private Docker operation failed")
	}
	if len(raw) > 4096 {
		return "", errors.New("private Docker output too large")
	}
	return strings.TrimSpace(string(raw)), nil
}
