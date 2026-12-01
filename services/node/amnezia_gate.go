package main

import "runtime"

// Advertise the implemented command driver wherever its pinned child image
// is supported. This describes protocol support, not TUN/UDP readiness.
// A Core is created only on an authorized desired-state command.
func awgDriverSupported() bool {
	return runtime.GOOS == "linux" && runtime.GOARCH == "amd64"
}
