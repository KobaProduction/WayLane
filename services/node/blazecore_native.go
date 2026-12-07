package main

// Native JSON editor input is validated before reaching the core.
// Private management sockets, certificates and generated grants remain Node-owned.
// This is not an Xray conversion or migration adapter.
import (
	"errors"
	"net"
	"net/netip"
	"regexp"
	"strconv"
	"strings"
)

const blazeNativeCapability = "blazecore.native-config.v1"

var errBlazeNative = errors.New("invalid native BlazeCore editor graph")

// Outbound VLESS credentials originate on independently managed servers.
// A canonical non-zero 128-bit UUID is valid even when it lacks RFC 4122
// version/variant bits. Do not reuse the strict UUIDv4 check for WayLane
// subscription identities or internal management epochs here.
var blazeNativeClientUUID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

func validBlazeNativeClientUUID(id string) bool {
	return blazeNativeClientUUID.MatchString(id) && id != "00000000-0000-0000-0000-000000000000"
}

func nativeKeys(m map[string]any, keys string) bool {
	if m == nil {
		return false
	}
	allowed := " " + keys + " "
	for key := range m {
		if key == "" || strings.Contains(key, " ") || !strings.Contains(allowed, " "+key+" ") {
			return false
		}
	}
	return true
}

func nativeMap(v any) map[string]any {
	m, _ := v.(map[string]any)
	return m
}
func nativeString(v any) string { s, _ := v.(string); return s }
func nativeScalar(v any) bool {
	switch v.(type) {
	case string, bool, float64:
		return true
	}
	return false
}
func nativeScalarFields(m map[string]any, except ...string) bool {
	for k, v := range m {
		skip := false
		for _, name := range except {
			if k == name {
				skip = true
				break
			}
		}
		if !skip && !nativeScalar(v) {
			return false
		}
	}
	return true
}

const nativeXhttpKeys = "type path host mode noSSEHeader scMaxBufferedPosts scMaxEachPostBytes scMinPostsIntervalMs sessionIDKey sessionIDPlacement sessionIDLength sessionIDTable seqKey seqPlacement uplinkHTTPMethod uplinkDataPlacement uplinkDataKey uplinkChunkSize xPaddingBytes xPaddingHeader xPaddingKey xPaddingMethod xPaddingObfsMode xPaddingPlacement xmux protocol"

func nativeXhttp(p map[string]any, managed bool) bool {
	if !nativeKeys(p, nativeXhttpKeys) || nativeString(p["type"]) != "xhttp" ||
		!nativeScalarFields(p, "protocol", "xmux") || !strings.HasPrefix(nativeString(p["path"]), "/") {
		return false
	}
	if v, ok := p["xmux"]; ok {
		m := nativeMap(v)
		if !nativeKeys(m, "maxConcurrency maxConnections cMaxReuseTimes hMaxRequestTimes hMaxReusableSecs hKeepAlivePeriod") || !nativeScalarFields(m) {
			return false
		}
	}
	inner := nativeMap(p["protocol"])
	if managed {
		return nativeString(p["mode"]) == "packet-up" &&
			nativeKeys(inner, "type managed_users udp_enabled decryption") && nativeScalarFields(inner) &&
			nativeString(inner["type"]) == "vless" && inner["managed_users"] == true
	}
	return nativeClientVless(inner)
}
func nativeClientVless(p map[string]any) bool {
	return nativeKeys(p, "type user_id encryption") && nativeScalarFields(p) &&
		nativeString(p["type"]) == "vless" && validBlazeNativeClientUUID(nativeString(p["user_id"]))
}
func nativeChain(m map[string]any) bool {
	if !nativeKeys(m, "address protocol") {
		return false
	}
	p := nativeMap(m["protocol"])
	if nativeString(p["type"]) == "direct" {
		return len(m) == 1 && len(p) == 1
	}
	if !nativeKeys(p, "type public_key sni_hostname short_id fingerprint vision protocol") ||
		nativeString(p["type"]) != "reality" || !nativeScalarFields(p, "protocol") {
		return false
	}
	host, port, err := net.SplitHostPort(nativeString(m["address"]))
	n, e := strconv.Atoi(port)
	if err != nil || e != nil || host == "" || n < 1 || n > 65535 {
		return false
	}
	inner := nativeMap(p["protocol"])
	return nativeClientVless(inner) || nativeXhttp(inner, false)
}
func nativeConditions(m map[string]any) bool {
	if !nativeKeys(m, "ip_cidr domain_keyword any_destination") || len(m) != 1 {
		return false
	}
	if v, ok := m["any_destination"]; ok {
		return v == true
	}
	for k, v := range m {
		list, ok := v.([]any)
		if !ok || len(list) == 0 || len(list) > 4096 {
			return false
		}
		for _, item := range list {
			s := nativeString(item)
			if s == "" || len(s) > 256 {
				return false
			}
			if k == "ip_cidr" {
				if _, err := netip.ParsePrefix(s); err != nil {
					return false
				}
			}
		}
	}
	return true
}
func nativeRules(v any) bool {
	rules, ok := v.([]any)
	if !ok || len(rules) == 0 || len(rules) > 64 {
		return false
	}
	for i, raw := range rules {
		m := nativeMap(raw)
		conditions := nativeMap(m["conditions"])
		if !nativeKeys(m, "conditions action client_chain no_resolve") || !nativeConditions(conditions) {
			return false
		}
		if v, ok := m["no_resolve"]; ok {
			if _, ok := v.(bool); !ok {
				return false
			}
		}
		switch nativeString(m["action"]) {
		case "allow":
			if !nativeChain(nativeMap(m["client_chain"])) {
				return false
			}
		case "block":
			if _, ok := m["client_chain"]; ok {
				return false
			}
		default:
			return false
		}
		terminal := conditions["any_destination"] == true
		if terminal != (i == len(rules)-1) {
			return false
		}
	}
	return true
}
func nativeDNS(v any) bool {
	m := nativeMap(v)
	if !nativeKeys(m, "servers") {
		return false
	}
	list, ok := m["servers"].([]any)
	if !ok || len(list) == 0 || len(list) > 16 {
		return false
	}
	for _, v := range list {
		s := nativeString(v)
		if !strings.HasPrefix(s, "udp://") {
			return false
		}
		host, port, err := net.SplitHostPort(strings.TrimPrefix(s, "udp://"))
		if err != nil || port != "53" || net.ParseIP(host) == nil {
			return false
		}
	}
	return true
}
func validateBlazeNative(entries []map[string]any, ports map[string]int) error {
	if len(entries) > 32 {
		return errBlazeNative
	}
	seen := map[int]bool{}
	for _, p := range ports {
		seen[p] = true
	}
	names := map[string]bool{}
	for _, m := range entries {
		if !nativeKeys(m, "name address transport protocol rules dns sniff") || nativeString(m["transport"]) != "tcp" {
			return errBlazeNative
		}
		name := nativeString(m["name"])
		if name == "" || len(name) > 128 || strings.HasPrefix(name, "waylane-") || names[name] {
			return errBlazeNative
		}
		names[name] = true
		host, port, err := net.SplitHostPort(nativeString(m["address"]))
		ip := net.ParseIP(host)
		n, e := strconv.Atoi(port)
		if err != nil || e != nil || ip == nil || n < 1024 || n > 65535 || seen[n] {
			return errBlazeNative
		}
		seen[n] = true
		p := nativeMap(m["protocol"])
		switch nativeString(p["type"]) {
		case "xhttp":
			if !(ip.IsLoopback() || ip.IsPrivate()) || !nativeXhttp(p, true) {
				return errBlazeNative
			}
		case "mixed", "socks":
			if !ip.IsLoopback() || !nativeKeys(p, "type username password udp_enabled") || !nativeScalarFields(p) ||
				nativeString(p["username"]) == "" || nativeString(p["password"]) == "" {
				return errBlazeNative
			}
		default:
			return errBlazeNative
		}
		if !nativeRules(m["rules"]) {
			return errBlazeNative
		}
		if v, ok := m["dns"]; ok && !nativeDNS(v) {
			return errBlazeNative
		}
		if v, ok := m["sniff"]; ok {
			if _, ok := v.(bool); !ok {
				return errBlazeNative
			}
		}
	}
	return nil
}
