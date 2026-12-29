package main

import "testing"

func TestCPUInterval(t *testing.T) {
	var sample cpuSampler
	for _, row := range []struct {
		line    string
		valid   bool
		percent float64
	}{
		{"cpu 30 0 0 70 0 0 0 0 4 0", false, 0},
		{"cpu 40 0 10 140 10 0 0 0 8 0\ncpu0 123", true, 20},
		{"cpu 40 0 10 140 10 0 0 0", false, 0},
		{"bad", false, 0},
		{"cpu 10 0 0 10 0 0 0 0", false, 0},
		{"cpu 10 0 0 20 0 0 0 0", true, 0},
	} {
		if pct, ok := sample.measure(row.line); ok != row.valid || pct != row.percent {
			t.Fatalf("%s: %v %v", row.line, pct, ok)
		}
	}
}
