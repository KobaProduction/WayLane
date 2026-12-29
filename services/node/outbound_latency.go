package main

import (
	"context"
	"encoding/json"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

const latencyCapability = "core.latency.v1"
const latencyHost = "www.gstatic.com"
const latencyURL = "https://" + latencyHost + "/generate_204"

type latencyRequest struct {
	Tags     []string `json:"tags"`
	Timeout  int      `json:"timeout"`
	Revision int      `json:"revision"`
}

// Only one batch per session. Never block heartbeats or the command reader.
func startLatency(ctx context.Context, busy chan struct{}, drivers map[string]coreDriver, msg *controlEnvelope, send func(*controlEnvelope) error) {
	select {
	case busy <- struct{}{}:
		go func() {
			defer func() { <-busy }()
			work, cancel := context.WithTimeout(ctx, 32*time.Second)
			defer cancel()
			reply, err := executeCoreCommand(work, drivers, msg)
			if err == nil && ctx.Err() == nil {
				_ = send(reply)
			}
		}()
	default:
		// Invalid requests get a regular error receipt without starting a second probe.
		if reply, err := executeCoreCommand(ctx, nil, msg); err == nil {
			_ = send(reply)
		}
	}
}

func measureOutbounds(ctx context.Context, driver coreDriver, generation uint64, raw json.RawMessage, payload map[string]any) error {
	var request latencyRequest
	if decodeCommand(raw, &request) != nil || request.Timeout < 1 || request.Timeout > 15 || len(request.Tags) < 1 || len(request.Tags) > 4 {
		return errCoreCommand
	}
	for _, tag := range request.Tags {
		if len(tag) > 512 || tag == "" || tag == "." || tag == ".." || strings.TrimSpace(tag) != tag || strings.ContainsAny(tag, "/\x00\r\n") {
			return errCoreCommand
		}
	}
	timeout := time.Duration(request.Timeout) * time.Second
	var probe func(context.Context, string) int
	switch d := driver.(type) {
	case *blazeCoreDriver:
		m, err := d.latencyManagement(ctx, int(generation), request.Revision)
		if err != nil {
			return err
		}
		probe = func(ctx context.Context, tag string) int { return m.outboundDelay(ctx, tag, timeout) }
	case *xrayCoreDriver:
		if !d.latencyMu.TryLock() {
			return errCoreCommand
		}
		defer d.latencyMu.Unlock()
		test, cleanup, err := d.startLatencyRuntime(ctx, int(generation), request.Tags)
		if err != nil {
			return err
		}
		defer cleanup()
		probe = test
	default:
		return errCoreCommand
	}
	payload["delays"] = measureBatch(ctx, request.Tags, timeout, probe)
	return nil
}

func measureBatch(ctx context.Context, tags []string, timeout time.Duration, probe func(context.Context, string) int) []any {
	delays := make([]any, len(tags))
	var batch sync.WaitGroup
	for i, tag := range tags {
		batch.Go(func() {
			work, cancel := context.WithTimeout(ctx, timeout)
			defer cancel()
			delays[i] = float64(probe(work, tag))
		})
	}
	batch.Wait()
	return delays
}

func (d *blazeCoreDriver) latencyManagement(ctx context.Context, generation, revision int) (blazeManagement, error) {
	if !d.mu.TryLock() {
		return blazeManagement{}, errCoreCommand
	}
	defer d.mu.Unlock()
	state, m, err := d.accessTarget(ctx)
	if err != nil || state.AppliedGeneration != generation || state.LastGeneration != generation {
		return blazeManagement{}, errCoreCommand
	}
	runtime, ok := d.engine.(*blazeChildRuntime)
	if !ok {
		return blazeManagement{}, errCoreCommand
	}
	base, err := runtime.generationDir(generation)
	if err != nil {
		return blazeManagement{}, err
	}
	journal, err := readBlazeProfileJournal(base)
	if err != nil || journal.Revision != revision || journal.Status != "applied" {
		return blazeManagement{}, errCoreCommand
	}
	return m, nil
}

func (m blazeManagement) outboundDelay(ctx context.Context, tag string, timeout time.Duration) int {
	// BlazeCore exposes its reserved direct exit as DIRECT in the management API.
	if tag == "direct" {
		tag = "DIRECT"
	}
	query := url.Values{"url": {latencyURL}, "timeout": {strconv.FormatInt(timeout.Milliseconds(), 10)}, "expected": {"204"}}
	var result struct {
		Delay int `json:"delay"`
	}
	path := "/proxies/" + url.PathEscape(tag) + "/delay?" + query.Encode()
	if m.request(ctx, "GET", path, nil, &result) != nil || result.Delay < 1 || result.Delay > 60000 {
		return 0
	}
	return result.Delay
}
