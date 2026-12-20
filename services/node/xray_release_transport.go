package main

import (
	"context"
	"errors"
	"runtime"
	"sync"
	"time"
)

type xrayReleaseStream struct {
	ctx          context.Context
	cancel       context.CancelFunc
	uuid         string
	driver       *xrayCoreDriver
	send         func(*controlEnvelope) error
	inFlight     chan struct{}
	workers      sync.WaitGroup
	progress     bool
	acknowledged bool
	enabled      bool
	observe      bool
}

func newXrayReleaseStream(ctx context.Context, uuid string, drivers map[string]coreDriver, send func(*controlEnvelope) error) *xrayReleaseStream {
	session, cancel := context.WithCancel(ctx)
	driver, _ := drivers[xrayReleaseCore].(*xrayCoreDriver)
	return &xrayReleaseStream{ctx: session, cancel: cancel, uuid: uuid, driver: driver, send: send,
		inFlight: make(chan struct{}, 1)}
}

func newXrayReleaseStreamSupported(driver *xrayCoreDriver) bool {
	return runtime.GOOS == "linux" && runtime.GOARCH == "amd64" && driver != nil
}

func (s *xrayReleaseStream) supported() bool {
	return newXrayReleaseStreamSupported(s.driver)
}

func (s *xrayReleaseStream) negotiate(m *controlEnvelope) {
	if s.acknowledged {
		s.enabled, s.observe = false, false
		s.cancel()
		return
	}
	s.acknowledged = true
	if !s.supported() || m == nil || m.NodeUUID != s.uuid {
		return
	}
	for _, candidate := range m.Payload.GetFields()["server_capabilities"].GetListValue().GetValues() {
		switch candidate.GetStringValue() {
		case coreProgressCapability:
			s.progress = true
		case xrayReleaseCapability:
			s.enabled = true
		case xrayReleaseObserveCapability:
			s.observe = true
		}
	}
}

func (s *xrayReleaseStream) close() { s.cancel(); s.workers.Wait() }

func (s *xrayReleaseStream) dispatch(m *controlEnvelope) error {
	req, err := decodeXrayReleaseEnvelope(m)
	if err != nil {
		return err
	}
	if !s.enabled || (m.Operation == "observe" && !s.observe) || s.ctx.Err() != nil || m.NodeUUID != s.uuid {
		return errors.New("Xray official release installation was not negotiated")
	}
	select {
	case s.inFlight <- struct{}{}:
		s.workers.Add(1)
		go s.execute(m)
		return nil
	default:
		payload, status, code := xrayReleaseFailure(req, "xray_release_busy")
		return s.result(m, payload, status, code)
	}
}

func (s *xrayReleaseStream) execute(m *controlEnvelope) {
	defer s.workers.Done()
	defer func() { <-s.inFlight }()
	ctx, cancel := context.WithTimeout(s.ctx, 5*time.Minute)
	defer cancel()
	ctx = withCoreProgress(ctx, s.progress, m, s.send)
	payload, status, code := s.driver.applyXrayRelease(ctx, m)
	if s.ctx.Err() == nil && payload != nil {
		_ = s.result(m, payload, status, code)
	}
}

func (s *xrayReleaseStream) result(m *controlEnvelope, payload map[string]any, status, code string) error {
	res, err := newControlMessage(s.uuid, xrayReleaseResultKind, xrayReleaseCore, m.Generation, payload)
	if err != nil {
		return err
	}
	res.Operation, res.Status, res.ErrorCode = m.Operation, status, code
	return s.send(res)
}
