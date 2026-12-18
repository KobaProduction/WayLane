package main

import (
	"context"
	"errors"
	"sync"
	"time"
)

type blazeReplacementStream struct {
	ctx               context.Context
	cancel            context.CancelFunc
	uuid              string
	driver            *blazeCoreDriver
	send              func(*controlEnvelope) error
	running           chan struct{}
	work              sync.WaitGroup
	prepare, activate bool
	acknowledged      bool
}

func newBlazeReplacementStream(
	ctx context.Context, uuid string, drivers map[string]coreDriver, send func(*controlEnvelope) error,
) *blazeReplacementStream {
	session, cancel := context.WithCancel(ctx)
	driver, _ := drivers[blazeCoreID].(*blazeCoreDriver)
	return &blazeReplacementStream{ctx: session, cancel: cancel, uuid: uuid, driver: driver,
		send: send, running: make(chan struct{}, 1)}
}

func (s *blazeReplacementStream) close() {
	s.cancel()
	s.work.Wait()
}

func (s *blazeReplacementStream) negotiate(hello *controlEnvelope, supported bool) {
	s.prepare, s.activate = false, false
	if s.acknowledged {
		// hello_ack is single-use. A duplicate cannot reauthorize a
		// replacement or leave an old pre-stop worker authorized.
		s.cancel()
		return
	}
	s.acknowledged = true
	if !supported || hello == nil {
		return
	}
	for _, cap := range hello.Payload.GetFields()["server_capabilities"].GetListValue().GetValues() {
		switch cap.GetStringValue() {
		case blazeReplacementCapability:
			s.prepare = true
		case blazeActivationCapability:
			s.activate = true
		}
	}
}

func (s *blazeReplacementStream) dispatch(message *controlEnvelope) error {
	req, err := decodeBlazeReplacement(message)
	if err != nil {
		return err
	}
	if s.ctx.Err() != nil || !s.prepare || (message.Operation == "confirm" && !s.activate) || s.driver == nil {
		return errors.New("BlazeCore replacement was not negotiated")
	}
	select {
	case s.running <- struct{}{}:
		s.work.Add(1)
		go s.run(message)
		return nil
	default:
		return s.sendResult(message, replacementFailure(req, "replacement_in_progress"))
	}
}

func (s *blazeReplacementStream) run(message *controlEnvelope) {
	defer s.work.Done()
	defer func() { <-s.running }()
	work, cancel := context.WithTimeout(s.ctx, 5*time.Minute)
	defer cancel()
	fields := s.driver.applyBlazeReplacement(work, message)
	if s.ctx.Err() == nil && fields != nil {
		_ = s.sendResult(message, fields)
	}
}

func (s *blazeReplacementStream) sendResult(message *controlEnvelope, fields map[string]any) error {
	payload, status, code := blazeReplacementWireResult(fields)
	result, err := newControlMessage(s.uuid, blazeReplacementResultKind, blazeCoreID, message.Generation, payload)
	if err != nil {
		return err
	}
	result.Operation = message.Operation
	result.Status, result.ErrorCode = status, code
	return s.send(result)
}

func blazeReplacementWireResult(fields map[string]any) (map[string]any, string, string) {
	status, _ := fields["status"].(string)
	code, _ := fields["error_code"].(string)
	same, _ := fields["rollback_epoch_unchanged"].(bool)
	if status == "rolled_back" && !same {
		status, code = "rollback_unknown", "replacement_access_reconciliation_required"
	}
	payload := map[string]any{"operation_id": fields["operation_id"]}
	if proof, ok := fields["prepared_fingerprint"].(string); ok {
		payload["prepared_fingerprint"] = proof
	}
	if status == "failed" || status == "rollback_unknown" {
		return payload, status, code
	}
	for _, k := range []string{"version", "archive_digest", "launcher_image", "executable_digest", "applied_generation", "runtime_epoch", "native_generation", "profile_revision"} {
		if v, ok := fields[k]; ok {
			payload[k] = v
		}
	}
	return payload, status, code
}
