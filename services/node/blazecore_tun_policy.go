package main

// A site-owned, private opt-in may expose only the TUN character device to
// the existing rootless BlazeCore child. It never grants CAP_NET_ADMIN,
// changes the host network namespace, or creates/owns a host TUN interface.
import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
)

const blazeTunDevice = "/dev/net/tun"
const blazeTunPolicyFile = "blazecore-tun-device.json"
const blazeTunPolicySchema = "waylane.blazecore.tun-device.v1"

var blazeTunDeviceName = regexp.MustCompile(`^wl-[A-Za-z0-9_-]{1,12}$`)

type blazeTunPolicy struct {
	Schema     string `json:"schema"`
	DeviceName string `json:"device_name"`
}

func readBlazeTunPolicy(stateDir string) (*blazeTunPolicy, error) {
	path := filepath.Join(stateDir, blazeTunPolicyFile)
	if _, err := os.Lstat(path); errors.Is(err, os.ErrNotExist) {
		return nil, nil
	} else if err != nil {
		return nil, errors.New("TUN operator policy unavailable")
	}
	raw, err := readBlazePrivateFile(path, 512)
	if err != nil {
		return nil, errors.New("TUN operator policy not private")
	}
	var policy blazeTunPolicy
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&policy) != nil || decoder.Decode(new(any)) != io.EOF ||
		policy.Schema != blazeTunPolicySchema || !blazeTunDeviceName.MatchString(policy.DeviceName) {
		return nil, errors.New("invalid TUN operator policy")
	}
	return &policy, nil
}

func blazeTunDeviceArgs(stateDir string) ([]string, error) {
	policy, err := readBlazeTunPolicy(stateDir)
	if err != nil || policy == nil {
		return nil, err
	}
	// The private daemon already runs as the non-root Agent. Docker mounts the
	// device into this child only; the site owner provisions and routes the
	// named interface separately. A missing device fails launch closed.
	return []string{"--device", blazeTunDevice + ":" + blazeTunDevice + ":rw"}, nil
}
