package main

import (
	"context"
	"encoding/json"
	"fmt"
	"path/filepath"
	"time"
)

const xrayLiveRollbackTimeout = 30 * time.Second

type xrayLiveStep struct {
	forward []string
	inverse []string
}

type xrayLivePlan struct {
	target string
	stage  func(string, json.RawMessage) (string, error)
	steps  []xrayLiveStep
}

func newXrayLiveStager(dir string, generation int) func(string, json.RawMessage) (string, error) {
	fileIndex := 0
	return func(kind string, value json.RawMessage) (string, error) {
		fileIndex++
		filename := fmt.Sprintf("live-%d-%d.json", generation, fileIndex)
		payload := []byte(value)
		if kind != "" {
			var err error
			payload, err = json.Marshal(map[string][]json.RawMessage{kind: {value}})
			if err != nil {
				return "", err
			}
		}
		path, err := privateXrayFile(dir, filename)
		if err != nil {
			return "", err
		}
		if err := writePrivateFile(path, payload); err != nil {
			return "", err
		}
		return "/etc/waylane-xray/" + filepath.Base(path), nil
	}
}

func (p *xrayLivePlan) command(verb string, args ...string) []string {
	return append([]string{verb, "-s", p.target}, args...)
}

func (p *xrayLivePlan) exchange(forward, inverse []string) {
	p.steps = append(p.steps, xrayLiveStep{forward: forward, inverse: inverse})
}

func (p *xrayLivePlan) handlers(kind, remove, add string, older, newer map[string]json.RawMessage) error {
	// Preserve the original outbound/inbound ordering; sort each union by tag.
	entries := make(map[string]json.RawMessage, len(older)+len(newer))
	for tag := range older {
		entries[tag] = nil
	}
	for tag := range newer {
		entries[tag] = nil
	}
	for _, tag := range sortedKeys(entries) {
		before, after := older[tag], newer[tag]
		if sameJSON(before, after) {
			continue
		}
		if kind == "inbounds" && len(before) > 0 && len(after) > 0 {
			protocol, removals, additions, usersOnly := usersOnlyDelta(before, after)
			if usersOnly && protocol != "" {
				if err := p.users(tag, before, removals, true); err != nil {
					return err
				}
				if err := p.users(tag, after, additions, false); err != nil {
					return err
				}
				continue
			}
		}
		if err := p.handler(kind, tag, remove, add, before, after); err != nil {
			return err
		}
	}
	return nil
}

func (p *xrayLivePlan) handler(kind, tag, remove, add string, before, after json.RawMessage) error {
	drop := p.command(remove, tag)
	if len(before) > 0 {
		path, err := p.stage(kind, before)
		if err != nil {
			return err
		}
		p.exchange(drop, p.command(add, path))
	}
	if len(after) > 0 {
		path, err := p.stage(kind, after)
		if err != nil {
			return err
		}
		p.exchange(p.command(add, path), drop)
	}
	return nil
}

func (p *xrayLivePlan) users(tag string, inbound json.RawMessage, users []json.RawMessage, removing bool) error {
	for _, user := range users {
		var account struct {
			Email string `json:"email"`
		}
		if err := json.Unmarshal(user, &account); err != nil {
			return err
		}
		path, err := p.stage("inbounds", makeUserDeltaInbound(inbound, user))
		if err != nil {
			return err
		}
		remove, add := p.command("rmu", "-tag="+tag, account.Email), p.command("adu", path)
		if removing {
			p.exchange(remove, add)
		} else {
			p.exchange(add, remove)
		}
	}
	return nil
}

func (p *xrayLivePlan) routing(candidate json.RawMessage) error {
	path, err := p.stage("", candidate)
	if err != nil {
		return err
	}
	// The prior config remains on this mount until final atomic promotion.
	p.exchange(p.command("adrules", path), p.command("adrules", "/etc/waylane-xray/config.json"))
	return nil
}

type xrayLiveCommand func(context.Context, ...string) error

func runXrayLiveChange(ctx context.Context, prepare func() ([]xrayLiveStep, error), run xrayLiveCommand, promote func() error) error {
	// Finish staging both directions before the first runtime mutation.
	steps, err := prepare()
	if err != nil {
		return fmt.Errorf("live Xray preparation failed before runtime change: %w", err)
	}
	for i, step := range steps {
		if err := ctx.Err(); err != nil {
			return rollbackXrayLive(ctx, steps[:i], run, err, false)
		}
		if err := run(ctx, step.forward...); err != nil {
			// A failed CLI call can have changed the Core before failing.
			// Invert only calls that acknowledged success; do not guess the failed call's effect.
			return rollbackXrayLive(ctx, steps[:i], run, err, true)
		}
	}
	if err := promote(); err != nil {
		return rollbackXrayLive(ctx, steps, run, err, false)
	}
	return nil
}

func rollbackXrayLive(ctx context.Context, applied []xrayLiveStep, run xrayLiveCommand, cause error, uncertain bool) error {
	// A canceled apply must not immediately cancel compensation. Bound the total retry-free undo time.
	rollbackCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), xrayLiveRollbackTimeout)
	defer cancel()
	for i := len(applied) - 1; i >= 0; i-- {
		if rollbackCtx.Err() != nil {
			uncertain = true
			break
		}
		if err := run(rollbackCtx, applied[i].inverse...); err != nil {
			uncertain = true
		}
	}
	if uncertain {
		return fmt.Errorf("live Xray change failed; rollback needs operator inspection: %w", cause)
	}
	if len(applied) == 0 {
		return fmt.Errorf("live Xray change failed before runtime mutation: %w", cause)
	}
	return fmt.Errorf("live Xray change failed; rollback commands succeeded: %w", cause)
}
