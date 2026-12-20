package main

import (
	"context"
	"crypto/rand"
	"strings"
	"time"
)

type preflightOperationKey struct{}
type preflightRunner func(context.Context, time.Duration, ...string) (string, error)

// Three local checks and a 120s pull share the enclosing four-minute command.
// Docker can take longer to create a sandbox than to execute its version probe.
const preflightLimit = 30 * time.Second

func runPreflight(ctx context.Context, run preflightRunner, args ...string) (string, error) {
	operation, _ := ctx.Value(preflightOperationKey{}).(string)
	if !blazeUUID.MatchString(operation) {
		operation = rand.Text()
	}
	name := "waylane-check-" + rand.Text()
	flags := []string{"run", "--rm", "--network", "none", "--name", name,
		"--label", "waylane.preflight.operation=" + operation}
	work, cancel := context.WithTimeout(ctx, preflightLimit)
	defer cancel()
	output, err := run(work, preflightLimit, append(flags, args...)...)
	if err != nil {
		cleanupPreflight(ctx, run, name, operation, work.Err() != nil)
	}
	return output, err
}

// An interrupted Docker CLI may leave a Created container despite --rm.
// Give an in-flight create time to settle, then remove only our immutable ID.
func cleanupPreflight(ctx context.Context, run preflightRunner, name, operation string, interrupted bool) {
	cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 12*time.Second)
	defer cancel()
	var ownedID string
	for {
		raw, err := run(cleanup, 3*time.Second, "ps", "-a", "--no-trunc",
			"--filter", "name=^/"+name+"$", "--filter", "label=waylane.preflight.operation="+operation,
			"--format", `{{.ID}}|{{.Names}}|{{.Label "waylane.preflight.operation"}}`)
		fields := strings.Split(strings.TrimSpace(raw), "|")
		if err == nil && raw != "" {
			if len(fields) != 3 || !blazeDockerID.MatchString(fields[0]) || fields[1] != name || fields[2] != operation ||
				(ownedID != "" && fields[0] != ownedID) {
				return
			}
			ownedID = fields[0]
			if _, err = run(cleanup, 8*time.Second, "rm", "-f", ownedID); err == nil {
				return
			}
		} else if err == nil && (!interrupted || ownedID != "") {
			return
		}
		select {
		case <-cleanup.Done():
			return
		case <-time.After(500 * time.Millisecond):
		}
	}
}
