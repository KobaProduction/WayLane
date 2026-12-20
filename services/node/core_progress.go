package main

import "context"

const coreProgressCapability = "core.progress.v1"

type coreProgressKey struct{}

func withCoreProgress(ctx context.Context, enabled bool, msg *controlEnvelope, send func(*controlEnvelope) error) context.Context {
	if !enabled || msg.Generation == 0 {
		return ctx
	}
	report := func(stage string) {
		update, err := newControlMessage(msg.NodeUUID, "core_progress", msg.CoreID, msg.Generation, nil)
		if err == nil {
			update.Status = stage
			_ = send(update)
		}
	}
	return context.WithValue(ctx, coreProgressKey{}, report)
}

func coreProgress(ctx context.Context, stage string) {
	if report, ok := ctx.Value(coreProgressKey{}).(func(string)); ok && ctx.Err() == nil {
		report(stage)
	}
}
