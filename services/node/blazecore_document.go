package main

import (
	"encoding/json"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
)

const blazeDocumentCapability = "blazecore.document.v1"

func blazeFields(source map[string]any) map[string]any {
	result := make(map[string]any, len(source))
	for k, v := range source {
		result[k] = v
	}
	return result
}

func blazeBinding(value any, registry map[string]any) bool {
	known := func(v any) bool { return registry[nativeString(v)] != nil }
	if known(value) {
		return true
	}
	lanes := nativeMap(value)
	if !nativeKeys(lanes, "tcp udp") || len(lanes) == 0 {
		return false
	}
	for transport, raw := range lanes {
		if known(raw) {
			if len(lanes) != 2 {
				return false
			}
			continue
		}
		fields := nativeMap(raw)
		allowed := "tls http unmatched"
		if transport == "udp" {
			allowed = "quic discord stun wireguard dtls unmatched"
		}
		if !nativeKeys(fields, allowed) || len(fields) == 0 {
			return false
		}
		for field, choice := range fields {
			if field == "unmatched" {
				if choice != "pass" && choice != "reject" {
					return false
				}
			} else if !known(choice) {
				action := nativeMap(choice)
				if len(action) != 1 || (action["action"] != "pass" && action["action"] != "reject") {
					return false
				}
			}
		}
	}
	return true
}

func blazeAuto(rule map[string]any, registry map[string]any) bool {
	auto := nativeMap(rule["anti_dpi_auto"])
	if !nativeKeys(auto, "target profiles transport fallback_profile") || len(rule) != 3 {
		return false
	}
	target, err := url.Parse(nativeString(auto["target"]))
	if err != nil || target.Scheme != "https" || target.Hostname() == "" || target.User != nil {
		return false
	}
	network := "tcp"
	switch auto["transport"] {
	case nil, "https":
	case "http3":
		network = "udp"
	default:
		return false
	}
	names, ok := auto["profiles"].([]any)
	if !ok || len(names) == 0 || len(names) > 4 {
		return false
	}
	for _, v := range names {
		if registry[nativeString(v)] == nil {
			return false
		}
	}
	if fallback, ok := auto["fallback_profile"]; ok && registry[nativeString(fallback)] == nil {
		return false
	}
	match := nativeMap(rule["match"])
	parts, _ := match["all"].([]any)
	if len(match) != 1 || len(parts) != 2 {
		return false
	}
	a, b := nativeMap(parts[0]), nativeMap(parts[1])
	hosts, _ := b["domain"].([]any)
	return len(a) == 1 && a["network"] == network && len(b) == 1 && len(hosts) == 1 && hosts[0] == strings.ToLower(target.Hostname())
}

func blazePolicy(policy map[string]any, targets map[string]bool, registry map[string]any, references map[string]bool) bool {
	actionOK := func(raw any) bool {
		a := nativeMap(raw)
		return len(a) == 1 && a["type"] == "reject" || len(a) == 2 && a["type"] == "route" && targets[nativeString(a["target"])]
	}
	if !nativeKeys(policy, "rules default") || !actionOK(policy["default"]) {
		return false
	}
	rules, ok := policy["rules"].([]any)
	if (!ok && policy["rules"] != nil) || len(rules) > 64 {
		return false
	}
	for _, raw := range rules {
		if ref, ok := raw.(string); ok {
			if !references[ref] {
				return false
			}
			continue
		}
		r := nativeMap(raw)
		if !nativeKeys(r, "match action no_resolve anti_dpi anti_dpi_auto") || !actionOK(r["action"]) {
			return false
		}
		if flag, ok := r["no_resolve"]; ok {
			if _, valid := flag.(bool); !valid {
				return false
			}
		}
		if _, ok := r["anti_dpi_auto"]; ok {
			if nativeMap(r["action"])["target"] != "direct" || !blazeAuto(r, registry) {
				return false
			}
			continue
		}
		if v, ok := r["anti_dpi"]; ok && (nativeMap(r["action"])["target"] != "direct" || registry[nativeString(v)] == nil) {
			return false
		}
		if !documentConditions(nativeMap(r["match"])) && !nativeMasks(r["match"]) {
			return false
		}
	}
	return true
}

// Validate operator-owned sections before merging the private management and
// subscriber baseline. Even a valid core document cannot replace owned sockets.
func validateBlazeDocument(doc map[string]any, ports map[string]int) error {
	if doc == nil {
		return nil
	}
	if doc["version"] != float64(1) || !nativeKeys(doc, "version inbounds outbounds groups routing certificates settings chains dns rule_sets probes") {
		return errBlazeNative
	}
	for k, v := range doc {
		if k != "version" && nativeMap(v) == nil {
			return errBlazeNative
		}
	}
	dns := nativeMap(doc["dns"])
	groups := nativeMap(dns["groups"])
	if dns != nil && !nativeKeys(dns, "groups default bootstrap") || len(groups) > 32 {
		return errBlazeNative
	}
	if bootstrap, ok := dns["bootstrap"]; ok {
		if _, err := netip.ParseAddrPort(nativeString(bootstrap)); err != nil {
			return errBlazeNative
		}
	}
	for name, resolver := range groups {
		if name == "" || name == "system" || !blazeResolver(resolver, groups, map[string]bool{name: true}) {
			return errBlazeNative
		}
	}
	if resolver, ok := dns["default"]; ok && !blazeResolver(resolver, groups, map[string]bool{}) {
		return errBlazeNative
	}
	for name, probe := range nativeMap(doc["probes"]) {
		if name == "" || !nativeKeys(nativeMap(probe), "url interval timeout tolerance lazy") ||
			!strings.HasPrefix(nativeString(nativeMap(probe)["url"]), "https://") {
			return errBlazeNative
		}
	}
	settings := nativeMap(doc["settings"])
	if settings != nil && !nativeKeys(settings, "anti_dpi_profiles reload_grace_secs") {
		return errBlazeNative
	}
	registry := nativeMap(settings["anti_dpi_profiles"])
	if _, present := settings["anti_dpi_profiles"]; present && registry == nil || len(registry) > 32 {
		return errBlazeNative
	}
	for name, v := range registry {
		if len(name) == 0 || len(name) > 63 || nativeString(nativeMap(v)["strategy"]) == "" {
			return errBlazeNative
		}
	}
	names := map[string]bool{}
	targets := map[string]bool{"direct": true}
	for _, section := range []string{"certificates", "groups", "outbounds", "chains", "inbounds"} {
		for name, value := range nativeMap(doc[section]) {
			if !nativeIdentity(name, names) || len(names) > 96 {
				return errBlazeNative
			}
			item := nativeMap(value)
			if item == nil {
				return errBlazeNative
			}
			switch section {
			case "certificates":
				if len(item) != 2 || item["type"] != "pem" || nativeString(item["data"]) == "" {
					return errBlazeNative
				}
			case "groups":
				if ref, ok := item["probe"]; ok {
					if nativeMap(doc["probes"])[nativeString(ref)] == nil {
						return errBlazeNative
					}
					for _, key := range []string{"url", "interval", "timeout", "tolerance", "lazy"} {
						if _, present := item[key]; present {
							return errBlazeNative
						}
					}
				}
				if !documentGroup(item) || item["client_group"] != nil {
					return errBlazeNative
				}
				targets[name] = true
			case "chains":
				if len(item) != 1 || !documentRoute(item["chain"], 0) {
					return errBlazeNative
				}
				targets[name] = true
			case "outbounds":
				if name == "direct" {
					return errBlazeNative
				}
				leaf := blazeFields(item)
				if raw, ok := leaf["anti_dpi"]; ok {
					if nativeMap(leaf["protocol"])["type"] != "direct" || !blazeBinding(raw, registry) {
						return errBlazeNative
					}
					delete(leaf, "anti_dpi")
				}
				if server, ok := leaf["server"]; ok {
					leaf["address"] = server
					delete(leaf, "server")
				}
				if item["address"] != nil || !documentChain(leaf) {
					return errBlazeNative
				}
				targets[name] = true
			}
		}
	}
	refs := map[string]bool{"allow-all-direct": true, "block-all": true}
	for _, key := range []string{"routing", "rule_sets"} {
		for name := range nativeMap(doc[key]) {
			if refs[name] || strings.HasPrefix(name, "waylane-") || name == "" || len(refs) >= 66 {
				return errBlazeNative
			}
			refs[name] = true
		}
	}
	for name, v := range nativeMap(doc["rule_sets"]) {
		set := nativeMap(v)
		if name == "" || !nativeKeys(set, "type rules") || set["type"] != "rules" {
			return errBlazeNative
		}
		if !blazePolicy(map[string]any{"rules": set["rules"], "default": map[string]any{"type": "reject"}}, targets, registry, refs) {
			return errBlazeNative
		}
	}
	policies := nativeMap(doc["routing"])
	for name, raw := range policies {
		if name == "" || strings.HasPrefix(name, "waylane-") || !blazePolicy(nativeMap(raw), targets, registry, refs) {
			return errBlazeNative
		}
	}
	sockets := map[string]bool{}
	for _, port := range ports {
		sockets["tcp:"+strconv.Itoa(port)] = true
	}
	for _, raw := range nativeMap(doc["inbounds"]) {
		listener := blazeFields(nativeMap(raw))
		policy := nativeString(listener["routing"])
		if policy != "allow-all-direct" && policy != "block-all" && policies[policy] == nil {
			return errBlazeNative
		}
		delete(listener, "routing")
		if !nativeKeys(listener, "listen transport protocol dns sniff tcp_settings quic_settings") {
			return errBlazeNative
		}
		if address, ok := listener["listen"]; ok {
			listener["address"] = address
			delete(listener, "listen")
		}
		if resolver, ok := listener["dns"]; ok {
			if !blazeResolver(resolver, groups, map[string]bool{}) {
				return errBlazeNative
			}
			delete(listener, "dns")
		}
		if !documentListener(listener, sockets) {
			return errBlazeNative
		}
	}
	return nil
}

func mergeBlazeDocument(base, source map[string]any) ([]byte, error) {
	for section, raw := range source {
		if section == "version" {
			continue
		}
		dest := nativeMap(base[section])
		if dest == nil {
			dest = map[string]any{}
			base[section] = dest
		}
		for name, item := range nativeMap(raw) {
			if _, exists := dest[name]; exists {
				return nil, errBlazeNative
			}
			dest[name] = item
		}
	}
	return json.Marshal(base)
}
