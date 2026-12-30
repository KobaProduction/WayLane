package main

import (
	"encoding/json"
	"reflect"
	"sort"
	"strconv"
)

// Document preflight exposes only a bounded structural summary, never config content.
func blazePlanReceipt(current blazeRuntimeSnapshot, mode string, before, after []byte) map[string]any {
	var oldDoc, newDoc map[string]any
	_ = json.Unmarshal(before, &oldDoc)
	_ = json.Unmarshal(after, &newDoc)
	sections := []any{}
	objects := []any{}
	for _, key := range []string{"inbounds", "outbounds", "routing", "settings", "groups", "certificates", "chains", "rule_sets", "dns", "probes"} {
		if reflect.DeepEqual(oldDoc[key], newDoc[key]) {
			continue
		}
		sections = append(sections, key)
		// Report only top-level object identities. Nested keys may be private hostnames.
		oldObjects, newObjects := nativeMap(oldDoc[key]), nativeMap(newDoc[key])
		names := map[string]bool{}
		for name := range oldObjects {
			names[name] = true
		}
		for name := range newObjects {
			names[name] = true
		}
		ordered := make([]string, 0, len(names))
		for name := range names {
			ordered = append(ordered, name)
		}
		sort.Strings(ordered)
		for _, name := range ordered {
			old, had := oldObjects[name]
			next, has := newObjects[name]
			if had == has && reflect.DeepEqual(old, next) {
				continue
			}
			operation := "changed"
			if !had {
				operation = "added"
			} else if !has {
				operation = "removed"
			}
			if len(objects) < 256 {
				objects = append(objects, map[string]any{"section": key, "name": name, "operation": operation})
			}
		}
	}
	disruptive := mode == "swap" && (hasBlazePacketRouter(oldDoc) || hasBlazePacketRouter(newDoc))
	if mode != "unchanged" {
		for _, raw := range nativeMap(oldDoc["inbounds"]) {
			item := nativeMap(raw)
			if item["transport"] == "quic" || nativeMap(item["transport"])["type"] == "quic" || nativeMap(item["protocol"])["type"] == "tuic" || nativeMap(item["protocol"])["type"] == "hysteria2" || item["tun"] != nil || nativeMap(item["protocol"])["type"] == "wireguard" {
				disruptive = true
			}
		}
	}
	return map[string]any{"epoch": current.Epoch, "native_generation": strconv.FormatUint(*current.Generation, 10),
		"mode": mode, "disruptive": disruptive, "sections": sections, "objects": objects}
}
