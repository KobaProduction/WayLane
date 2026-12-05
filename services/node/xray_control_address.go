package main

import (
	"encoding/json"
	"errors"
	"os"
	"reflect"
)

const xrayControlSocket = "/run/waylane-xray/control.sock"
const xrayControlTmpfs = "/run/waylane-xray:rw,nosuid,nodev,noexec,size=1m,mode=0700"

// Compatibility only for already materialized, running legacy children.
const legacyXrayControlListen = "127.0.0.1:10085"

var xrayControlServices = []string{"HandlerService", "RoutingService", "StatsService"}

// The socket path belongs to the Xray child's private tmpfs. Both the API
// server and its CLI run inside that child; host-network Nodes cannot share
// or collide on this socket. Legacy loopback is accepted only from the
// existing local runtime config, never as a new deployment default.
func validateXrayControlAddress(listen string) error {
	if listen != xrayControlSocket && listen != legacyXrayControlListen {
		return errors.New("invalid Node-owned Xray control endpoint")
	}
	return nil
}

func xrayControlTarget(listen string) string {
	if listen == xrayControlSocket {
		return "unix:" + listen
	}
	return listen
}

func xrayControlAddressFromConfig(config map[string]json.RawMessage) (string, error) {
	var api struct {
		Tag      string   `json:"tag"`
		Listen   string   `json:"listen"`
		Services []string `json:"services"`
	}
	if json.Unmarshal(config["api"], &api) != nil || api.Tag != xrayControlTag || !reflect.DeepEqual(api.Services, xrayControlServices) {
		return "", errors.New("Xray runtime has no Node-owned control API")
	}
	if err := validateXrayControlAddress(api.Listen); err != nil {
		return "", err
	}
	return api.Listen, nil
}

func runtimeXrayControlAddress(dir string) (string, error) {
	file, err := privateXrayFile(dir, "config.json")
	if err != nil {
		return "", err
	}
	raw, err := os.ReadFile(file)
	if err != nil {
		return "", err
	}
	var config map[string]json.RawMessage
	if json.Unmarshal(raw, &config) != nil {
		return "", errors.New("invalid private Xray runtime configuration")
	}
	return xrayControlAddressFromConfig(config)
}
