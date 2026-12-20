package main

// Native JSON editor input is validated before reaching the core.
// Private management sockets, certificates and generated grants remain Node-owned.
// This is not an Xray conversion or migration adapter.
import (
	"errors"
	"net"
	"net/netip"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

const blazeNativeCapability = "blazecore.native-config"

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
	if !nativeKeys(m, "address protocol name transport tcp_settings quic_settings bind_interface") {
		return false
	}
	protocol := nativeMap(m["protocol"])
	kind := nativeString(protocol["type"])
	if kind == "direct" {
		return len(m) == 1 && len(protocol) == 1
	}
	switch kind {
	case "reality":
		inner := nativeMap(protocol["protocol"])
		if !nativeClientVless(inner) && !nativeXhttp(inner, false) {
			return false
		}
	case "wireguard", "tls", "xhttp", "socks", "http", "vless", "vmess",
		"trojan", "shadowsocks", "hysteria2", "tuic", "anytls", "naive",
		"snell", "shadowtls":
		// The native CLI parser validates nested protocol and transport details.
	default:
		return false
	}
	host, port, err := net.SplitHostPort(nativeString(m["address"]))
	number, parseErr := strconv.Atoi(port)
	return err == nil && parseErr == nil && host != "" && number >= 1 && number <= 65535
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
func nativeMasks(value any) bool {
	switch masks := value.(type) {
	case string:
		return masks != "" && len(masks) <= 256
	case []any:
		if len(masks) == 0 || len(masks) > 256 {
			return false
		}
		for _, mask := range masks {
			name := nativeString(mask)
			if name == "" || len(name) > 256 {
				return false
			}
		}
		return true
	default:
		return false
	}
}

func nativeRules(value any) bool {
	rules, ok := value.([]any)
	if !ok || len(rules) == 0 || len(rules) > 64 {
		return false
	}
	for i, raw := range rules {
		rule := nativeMap(raw)
		if !nativeKeys(rule, "conditions mask masks action client_chain client_chains no_resolve") {
			return false
		}
		conditions, hasConditions := rule["conditions"]
		mask, hasMask := rule["mask"]
		masks, hasMasks := rule["masks"]
		if hasConditions == (hasMask || hasMasks) || hasMask && hasMasks {
			return false
		}
		if hasConditions {
			parsed := nativeMap(conditions)
			if !nativeConditions(parsed) || (parsed["any_destination"] == true) != (i == len(rules)-1) {
				return false
			}
		} else {
			candidate := mask
			if hasMasks {
				candidate = masks
			}
			if !nativeMasks(candidate) {
				return false
			}
		}
		if flag, ok := rule["no_resolve"]; ok {
			if _, isBool := flag.(bool); !isBool {
				return false
			}
		}
		chain, hasChain := rule["client_chain"]
		chains, hasChains := rule["client_chains"]
		if hasChain && hasChains {
			return false
		}
		switch nativeString(rule["action"]) {
		case "allow":
			if hasChain && !nativeRoute(chain, 0) || hasChains && !nativeRoute(chains, 0) {
				return false
			}
		case "block":
			if hasChain || hasChains {
				return false
			}
		default:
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

// Native entries are validated twice: Backend bounds the operator request,
// while Node enforces owned resources before invoking the BlazeCore parser.
func nativeIdentity(name string, names map[string]bool) bool {
	if name == "" || len(name) > 128 || strings.HasPrefix(name, "waylane-") || names[name] {
		return false
	}
	names[name] = true
	return true
}

func nativeRoute(value any, depth int) bool {
	if depth > 8 {
		return false
	}
	switch route := value.(type) {
	case string:
		return route != "" && len(route) <= 128 && !strings.HasPrefix(route, "waylane-")
	case []any:
		if len(route) == 0 || len(route) > 16 {
			return false
		}
		for _, item := range route {
			if !nativeRoute(item, depth+1) {
				return false
			}
		}
		return true
	case map[string]any:
		if pool, ok := route["pool"]; ok {
			return len(route) == 1 && nativeRoute(pool, depth+1)
		}
		if chain, ok := route["chain"]; ok {
			if !nativeKeys(route, "name chain") {
				return false
			}
			if name, ok := route["name"]; ok && nativeString(name) == "" {
				return false
			}
			return nativeRoute(chain, depth+1)
		}
		return nativeChain(route)
	default:
		return false
	}
}

func nativeGroup(group map[string]any) bool {
	if !nativeKeys(group, "client_group type default client_chains client_chain url interval timeout tolerance lazy") {
		return false
	}
	kind := nativeString(group["type"])
	if kind == "" {
		kind = "round-robin"
	}
	if kind != "round-robin" && kind != "selector" && kind != "url-test" {
		return false
	}
	if _, ok := group["default"]; ok && kind != "selector" {
		return false
	}
	if kind != "url-test" {
		for _, key := range []string{"url", "interval", "timeout", "tolerance", "lazy"} {
			if _, ok := group[key]; ok {
				return false
			}
		}
	}
	chains, multi := group["client_chains"]
	chain, single := group["client_chain"]
	if multi == single {
		return false
	}
	if single {
		chains = chain
	}
	return nativeRoute(chains, 0)
}

func nativeListener(listener map[string]any, sockets map[string]bool) bool {
	if !nativeKeys(listener, "name address transport protocol rules dns sniff tcp_settings quic_settings") {
		return false
	}
	protocol := nativeMap(listener["protocol"])
	kind := nativeString(protocol["type"])
	transport := nativeString(listener["transport"])
	if transport == "" {
		transport = "tcp"
		if kind == "wireguard" {
			transport = "udp"
		}
	}
	if transport != "tcp" && transport != "udp" && transport != "quic" {
		return false
	}
	switch kind {
	case "xhttp":
		if !nativeXhttp(protocol, true) {
			return false
		}
	case "mixed", "socks":
		if !nativeKeys(protocol, "type username password udp_enabled") || !nativeScalarFields(protocol) ||
			nativeString(protocol["username"]) == "" || nativeString(protocol["password"]) == "" {
			return false
		}
	case "http", "shadowsocks", "trojan", "vmess", "vless", "anytls", "naive", "snell":
		// Native CLI preflight checks the actual protocol credentials.
	case "tls":
		present := false
		for _, key := range []string{"tls_targets", "sni_targets", "reality_targets", "default_target"} {
			if targets := nativeMap(protocol[key]); len(targets) > 0 {
				present = true
			}
		}
		if !present {
			return false
		}
	case "wireguard":
		peers, ok := protocol["peers"].([]any)
		if !ok || len(peers) == 0 || transport != "udp" {
			return false
		}
	case "hysteria2", "tuic":
		if transport != "quic" || len(nativeMap(listener["quic_settings"])) == 0 {
			return false
		}
		if kind == "hysteria2" && nativeString(protocol["password"]) == "" {
			return false
		}
		if kind == "tuic" && (nativeString(protocol["uuid"]) == "" || nativeString(protocol["password"]) == "") {
			return false
		}
	default:
		return false
	}
	if transport == "udp" && kind != "wireguard" || transport == "quic" &&
		kind != "hysteria2" && kind != "tuic" && kind != "xhttp" {
		return false
	}
	if transport == "quic" && len(nativeMap(listener["quic_settings"])) == 0 {
		return false
	}
	if address, ok := listener["address"]; ok {
		host, port, err := net.SplitHostPort(nativeString(address))
		ip := net.ParseIP(host)
		number, parseErr := strconv.Atoi(port)
		network := "tcp"
		if transport != "tcp" {
			network = "udp"
		}
		socket := network + ":" + port
		if err != nil || parseErr != nil || ip == nil || number < 1024 || number > 65535 || sockets[socket] {
			return false
		}
		sockets[socket] = true
		if kind == "xhttp" && !ip.IsLoopback() && !ip.IsPrivate() {
			return false
		}
		if (kind == "socks" || kind == "mixed" || kind == "http") && !ip.IsLoopback() {
			return false
		}
	} else if kind != "wireguard" || protocol["peer_client_chain"] == nil {
		return false
	}
	if value, ok := listener["rules"]; ok && !nativeRules(value) {
		return false
	}
	if value, ok := listener["dns"]; ok && !nativeDNS(value) {
		return false
	}
	if value, ok := listener["sniff"]; ok {
		if _, valid := value.(bool); !valid {
			return false
		}
	}
	return true
}

func validateBlazeNative(entries []map[string]any, ports map[string]int) error {
	if len(entries) > 32 {
		return errBlazeNative
	}
	names := map[string]bool{}
	sockets := map[string]bool{}
	for _, port := range ports {
		sockets["tcp:"+strconv.Itoa(port)] = true
	}
	for _, entry := range entries {
		switch {
		case entry == nil:
			return errBlazeNative
		case entry["pem"] != nil:
			if len(entry) != 2 || !nativeKeys(entry, "pem data") ||
				!nativeIdentity(nativeString(entry["pem"]), names) ||
				nativeString(entry["data"]) == "" {
				return errBlazeNative
			}
		case entry["client_group"] != nil:
			if !nativeIdentity(nativeString(entry["client_group"]), names) || !nativeGroup(entry) {
				return errBlazeNative
			}
		default:
			if !nativeIdentity(nativeString(entry["name"]), names) || !nativeListener(entry, sockets) {
				return errBlazeNative
			}
		}
	}
	return nil
}

func blazePredicate(m map[string]any, depth int) bool {
	if depth > 8 || len(m) != 1 {
		return false
	}
	for key, v := range m {
		switch key {
		case "any_destination":
			return v == true
		case "network":
			return v == "tcp" || v == "udp"
		case "not":
			return blazePredicate(nativeMap(v), depth+1)
		case "all", "any":
			children, ok := v.([]any)
			if !ok || len(children) == 0 || len(children) > 64 {
				return false
			}
			for _, child := range children {
				if !blazePredicate(nativeMap(child), depth+1) {
					return false
				}
			}
			return true
		case "domain_keyword", "domain", "domain_suffix", "subdomains", "domain_pattern", "domain_regex", "ip_cidr", "masks", "destination_port_range", "destination_port", "protocol":
		default:
			return false
		}
		list, ok := v.([]any)
		if !ok {
			list = []any{v}
		}
		if len(list) == 0 || len(list) > 4096 {
			return false
		}
		for _, raw := range list {
			if key == "destination_port" {
				n, ok := raw.(float64)
				if !ok || n < 1 || n > 65535 || float64(int(n)) != n {
					return false
				}
				continue
			}
			text := nativeString(raw)
			if text == "" || len(text) > 256 {
				return false
			}
			if key == "ip_cidr" {
				if _, err := netip.ParsePrefix(text); err != nil {
					return false
				}
			}
		}
	}
	return true
}

func blazeResolver(v any, groups map[string]any, active map[string]bool) bool {
	return resolveBlazeGroup(v, groups, active, map[string]bool{})
}

func resolveBlazeGroup(v any, groups map[string]any, active, done map[string]bool) bool {
	m := nativeMap(v)
	if !nativeKeys(m, "servers") {
		return false
	}
	list, ok := m["servers"].([]any)
	if one, valid := m["servers"].(string); valid {
		list = []any{one}
		ok = true
	}
	if !ok || len(list) == 0 || len(list) > 16 {
		return false
	}
	seen := map[string]bool{}
	for _, v := range list {
		value := nativeString(v)
		if value == "" || len(value) > 512 || seen[value] {
			return false
		}
		seen[value] = true
		if value == "system" {
			continue
		}
		if group, exists := groups[value]; exists {
			if active[value] || len(active) > 32 {
				return false
			}
			if done[value] {
				continue
			}
			active[value] = true
			if !resolveBlazeGroup(group, groups, active, done) {
				return false
			}
			done[value] = true
			delete(active, value)
			continue
		}
		uri, err := url.Parse(value)
		if err != nil || uri.Hostname() == "" || uri.User != nil || uri.RawQuery != "" || uri.Fragment != "" || strings.HasSuffix(uri.Host, ":") {
			return false
		}
		if net.ParseIP(uri.Hostname()) == nil && !blazeDNSName(uri.Hostname()) {
			return false
		}
		switch uri.Scheme {
		case "udp", "tcp", "tls":
			if uri.Path != "" {
				return false
			}
		case "https", "h3":
		default:
			return false
		}
		if port := uri.Port(); port != "" {
			n, err := strconv.Atoi(port)
			if err != nil || n < 1 || n > 65535 {
				return false
			}
		}
	}
	return true
}

// Native entries are validated twice: Backend bounds the operator request,
// while Node enforces owned resources before invoking the BlazeCore parser.

func operatorProtocolAllowed(value any, path []string) bool {
	switch v := value.(type) {
	case []any:
		for _, child := range v {
			if !operatorProtocolAllowed(child, nil) {
				return false
			}
		}
	case map[string]any:
		for key, child := range v {
			switch key {
			case "management", "management_api", "cache_file_path":
				return false
			case "managed_users":
				if child != false && (path == nil || len(path) != 0 || child != true) {
					return false
				}
			}
			var remaining []string
			if len(path) > 0 && key == path[0] {
				remaining = path[1:]
			}
			if !operatorProtocolAllowed(child, remaining) {
				return false
			}
		}
	}
	return true
}

func documentChain(m map[string]any) bool {
	if !nativeKeys(m, "address protocol name transport tcp_settings quic_settings bind_interface") {
		return false
	}
	protocol := nativeMap(m["protocol"])
	kind := nativeString(protocol["type"])
	if kind == "direct" {
		return len(m) == 1 && len(protocol) == 1
	}
	switch kind {
	case "reality":
		inner := nativeMap(protocol["protocol"])
		if !nativeClientVless(inner) && !nativeXhttp(inner, false) {
			return false
		}
	case "wireguard", "tls", "xhttp", "socks", "http", "vless", "vmess",
		"trojan", "shadowsocks", "hysteria2", "tuic", "anytls", "naive",
		"snell", "shadowtls", "ws", "websocket":
		// The native CLI parser validates nested protocol and transport details.
	default:
		return false
	}
	host, port, err := net.SplitHostPort(nativeString(m["address"]))
	number, parseErr := strconv.Atoi(port)
	return err == nil && parseErr == nil && host != "" && number >= 1 && number <= 65535
}

func documentConditions(m map[string]any) bool { return blazePredicate(m, 0) }

func documentDNS(v any) bool { return blazeResolver(v, nil, nil) }

func documentGroup(group map[string]any) bool {
	if !nativeKeys(group, "client_group type default client_chains client_chain url interval timeout tolerance lazy probe") {
		return false
	}
	kind := nativeString(group["type"])
	if kind == "" {
		kind = "round-robin"
	}
	if kind != "round-robin" && kind != "selector" && kind != "url-test" {
		return false
	}
	if _, ok := group["default"]; ok && kind != "selector" {
		return false
	}
	if kind != "url-test" {
		for _, key := range []string{"url", "interval", "timeout", "tolerance", "lazy", "probe"} {
			if _, ok := group[key]; ok {
				return false
			}
		}
	}
	chains, multi := group["client_chains"]
	chain, single := group["client_chain"]
	if multi == single {
		return false
	}
	if single {
		chains = chain
	}
	return documentRoute(chains, 0)
}

func documentListener(listener map[string]any, sockets map[string]bool) bool {
	if !nativeKeys(listener, "name address transport protocol rules dns sniff tcp_settings quic_settings") {
		return false
	}
	protocol := nativeMap(listener["protocol"])
	kind := nativeString(protocol["type"])
	if !operatorProtocolAllowed(protocol, managedLeafPath(protocol)) {
		return false
	}
	transport := nativeString(listener["transport"])
	if transport == "" {
		transport = "tcp"
		if kind == "wireguard" {
			transport = "udp"
		}
	}
	if transport != "tcp" && transport != "udp" && transport != "quic" {
		return false
	}
	switch kind {
	case "xhttp":
		if !nativeXhttp(protocol, true) {
			return false
		}
	case "mixed", "socks":
		if !nativeKeys(protocol, "type username password udp_enabled") || !nativeScalarFields(protocol) ||
			nativeString(protocol["username"]) == "" || nativeString(protocol["password"]) == "" {
			return false
		}
	case "http", "shadowsocks", "trojan", "vmess", "vless", "anytls", "naive", "snell":
		// Native CLI preflight checks the actual protocol credentials.
	case "tls":
		present := false
		for _, key := range []string{"tls_targets", "sni_targets", "reality_targets", "default_target"} {
			if targets := nativeMap(protocol[key]); len(targets) > 0 {
				present = true
			}
		}
		if !present {
			return false
		}
	case "wireguard":
		peers, ok := protocol["peers"].([]any)
		if !ok || len(peers) == 0 || transport != "udp" {
			return false
		}
	case "hysteria2", "tuic":
		if transport != "quic" || len(nativeMap(listener["quic_settings"])) == 0 {
			return false
		}
		if kind == "hysteria2" && nativeString(protocol["password"]) == "" {
			return false
		}
		if kind == "tuic" && (nativeString(protocol["uuid"]) == "" || nativeString(protocol["password"]) == "") {
			return false
		}
	default:
		return false
	}
	if transport == "udp" && kind != "wireguard" || transport == "quic" &&
		kind != "hysteria2" && kind != "tuic" && kind != "xhttp" {
		return false
	}
	if transport == "quic" && len(nativeMap(listener["quic_settings"])) == 0 {
		return false
	}
	if address, ok := listener["address"]; ok {
		host, port, err := net.SplitHostPort(nativeString(address))
		ip := net.ParseIP(host)
		number, parseErr := strconv.Atoi(port)
		network := "tcp"
		if transport != "tcp" {
			network = "udp"
		}
		socket := network + ":" + port
		if err != nil || parseErr != nil || ip == nil || number < 1024 || number > 65535 || sockets[socket] {
			return false
		}
		sockets[socket] = true
		if kind == "xhttp" && !ip.IsLoopback() && !ip.IsPrivate() {
			return false
		}
		if (kind == "socks" || kind == "mixed" || kind == "http") && !ip.IsLoopback() {
			return false
		}
	} else if kind != "wireguard" || protocol["peer_client_chain"] == nil {
		return false
	}
	if value, ok := listener["rules"]; ok && !documentRules(value) {
		return false
	}
	if value, ok := listener["dns"]; ok && !documentDNS(value) {
		return false
	}
	if value, ok := listener["sniff"]; ok {
		if _, valid := value.(bool); !valid {
			return false
		}
	}
	return true
}

func documentRules(value any) bool {
	rules, ok := value.([]any)
	if !ok || len(rules) == 0 || len(rules) > 64 {
		return false
	}
	for i, raw := range rules {
		rule := nativeMap(raw)
		if !nativeKeys(rule, "conditions mask masks action client_chain client_chains no_resolve") {
			return false
		}
		conditions, hasConditions := rule["conditions"]
		mask, hasMask := rule["mask"]
		masks, hasMasks := rule["masks"]
		if hasConditions == (hasMask || hasMasks) || hasMask && hasMasks {
			return false
		}
		if hasConditions {
			parsed := nativeMap(conditions)
			if !documentConditions(parsed) || (parsed["any_destination"] == true) != (i == len(rules)-1) {
				return false
			}
		} else {
			candidate := mask
			if hasMasks {
				candidate = masks
			}
			if !nativeMasks(candidate) {
				return false
			}
		}
		if flag, ok := rule["no_resolve"]; ok {
			if _, isBool := flag.(bool); !isBool {
				return false
			}
		}
		chain, hasChain := rule["client_chain"]
		chains, hasChains := rule["client_chains"]
		if hasChain && hasChains {
			return false
		}
		switch nativeString(rule["action"]) {
		case "allow":
			if hasChain && !documentRoute(chain, 0) || hasChains && !documentRoute(chains, 0) {
				return false
			}
		case "block":
			if hasChain || hasChains {
				return false
			}
		default:
			return false
		}
	}
	return true
}

func documentRoute(value any, depth int) bool {
	if depth > 8 {
		return false
	}
	switch route := value.(type) {
	case string:
		return route != "" && len(route) <= 128 && !strings.HasPrefix(route, "waylane-")
	case []any:
		if len(route) == 0 || len(route) > 16 {
			return false
		}
		for _, item := range route {
			if !documentRoute(item, depth+1) {
				return false
			}
		}
		return true
	case map[string]any:
		if pool, ok := route["pool"]; ok {
			return len(route) == 1 && documentRoute(pool, depth+1)
		}
		if chain, ok := route["chain"]; ok {
			if !nativeKeys(route, "name chain") {
				return false
			}
			if name, ok := route["name"]; ok && nativeString(name) == "" {
				return false
			}
			return documentRoute(chain, depth+1)
		}
		return documentChain(route)
	default:
		return false
	}
}
