package main

import (
	"context"
	"strings"
	"testing"
	"time"
)

func TestInterruptedPreflightCleansOnlyMatchingContainer(t *testing.T) {
	for _, owner := range []string{"exact", "other-name", "other-operation", "invalid-id"} {
		t.Run(owner, func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.WithValue(t.Context(), preflightOperationKey{}, syncSubjectA))
			defer cancel()
			id := strings.Repeat("a", 64)
			var name, removed string
			visible := false
			run := func(work context.Context, limit time.Duration, args ...string) (string, error) {
				if work.Err() != nil {
					t.Fatal("canceled cleanup")
				}
				switch args[0] {
				case "run":
					if limit != 30*time.Second || args[5] == "" || args[7] != "waylane.preflight.operation="+syncSubjectA {
						t.Fatal("missing preflight fence")
					}
					name = args[5]
					cancel()
					return "", context.Canceled
				case "ps":
					if owner == "exact" && !visible {
						visible = true
						return "", nil
					}
					switch owner {
					case "other-name":
						return id + "|foreign|" + syncSubjectA, nil
					case "other-operation":
						return id + "|" + name + "|" + syncSubjectB, nil
					case "invalid-id":
						return "name|" + name + "|" + syncSubjectA, nil
					}
					return id + "|" + name + "|" + syncSubjectA, nil
				case "rm":
					removed = strings.Join(args, " ")
					return "", nil
				default:
					t.Fatal("unexpected command")
					return "", nil
				}
			}
			if _, err := runPreflight(ctx, run, "image", "version"); err == nil {
				t.Fatal("interrupted check succeeded")
			}
			if (owner == "exact" && removed != "rm -f "+id) || (owner != "exact" && removed != "") {
				t.Fatal("incorrect cleanup target")
			}
		})
	}
}

func TestPreflightRetriesTransientRemovalOnlyAfterFreshIdentityCheck(t *testing.T) {
	for _, changed := range []bool{false, true} {
		id := strings.Repeat("a", 64)
		var commands []string
		run := func(_ context.Context, _ time.Duration, args ...string) (string, error) {
			commands = append(commands, args[0])
			if args[0] == "ps" {
				current := id
				if changed && len(commands) > 1 {
					current = strings.Repeat("b", 64)
				}
				return current + "|probe|" + syncSubjectA, nil
			}
			if args[0] != "rm" || args[2] != id {
				t.Fatal("foreign cleanup")
			}
			if len(commands) == 2 {
				return "", context.DeadlineExceeded
			}
			return "", nil
		}
		cleanupPreflight(t.Context(), run, "probe", syncSubjectA, false)
		expected := "ps rm ps rm"
		if changed {
			expected = "ps rm ps"
		}
		if strings.Join(commands, " ") != expected {
			t.Fatalf("unexpected cleanup %v", commands)
		}
	}
}
