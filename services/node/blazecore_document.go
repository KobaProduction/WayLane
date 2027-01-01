package main

import (
	"encoding/json"
	"net/netip"
	"strconv"
	"strings"
)

const blazeDocumentCapability = "blazecore.document.v1"

// Panel owns editor semantics. Guard Node resources before merging the
// operator document. The selected binary checks the result before CAS.
func validateBlazeDocument(doc map[string]any, ports, required map[string]int) error {
	if doc == nil {
		return nil
	}
	if doc["version"] != float64(1) || !nativeKeys(doc, "version inbounds outbounds groups routing certificates settings chains dns rule_sets probes") {
		return errBlazeNative
	}
	sockets := map[string]bool{}
	for _, port := range ports {
		sockets["tcp:"+strconv.Itoa(port)] = true
	}
	for section, raw := range doc {
		if section == "version" {
			continue
		}
		items := nativeMap(raw)
		if items == nil || section == "settings" && !nativeKeys(items, "anti_dpi_profiles reload_grace_secs") {
			return errBlazeNative
		}
		for name, value := range items {
			if name == "" || strings.HasPrefix(name, "waylane-") || !documentResourceAllowed(section, name, value, sockets, required) {
				return errBlazeNative
			}
		}
	}
	return nil
}

func documentResourceAllowed(section, name string, value any, sockets map[string]bool, required map[string]int) bool {
	item := nativeMap(value)
	switch section {
	case "dns":
		if name == "groups" {
			return namedResourcesAllowed(item)
		}
	case "settings":
		if name == "anti_dpi_profiles" {
			return namedResourcesAllowed(item)
		}
	case "inbounds":
		return documentListener(item, sockets, required)
	case "certificates":
		return len(item) == 2 && item["type"] == "pem" && nativeString(item["data"]) != ""
	case "outbounds":
		if name == "direct" || item == nil {
			return false
		}
	case "rule_sets":
		// File and remote providers cannot be supplied through rule data.
		if !nativeKeys(item, "type rules") || item["type"] != "rules" {
			return false
		}
	case "routing":
		if name == "allow-all-direct" || name == "block-all" {
			return false
		}
	}
	return operatorProtocolAllowed(value, nil)
}

// Registry keys are operator names. Only their values contain option fields.
func namedResourcesAllowed(items map[string]any) bool {
	if items == nil {
		return false
	}
	for _, item := range items {
		if !operatorProtocolAllowed(item, nil) {
			return false
		}
	}
	return true
}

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
			case "management", "management_api", "cache_file_path", "clash_api_path", "tun_device", "file_path":
				return false
			case "target", "routing", "client_group", "cert", "key":
				if strings.HasPrefix(nativeString(child), "waylane-") {
					return false
				}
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

func documentListener(listener map[string]any, sockets map[string]bool, required map[string]int) bool {
	if !nativeKeys(listener, "listen transport protocol routing dns sniff tcp_settings quic_settings") {
		return false
	}
	protocol := nativeMap(listener["protocol"])
	kind := nativeString(protocol["type"])
	for key, value := range listener {
		if key != "protocol" && !operatorProtocolAllowed(value, nil) {
			return false
		}
	}
	path := managedLeafPath(protocol)
	if strings.HasPrefix(nativeString(listener["routing"]), "waylane-") || !operatorProtocolAllowed(protocol, path) {
		return false
	}
	network := listenerNetwork(kind, nativeString(listener["transport"]))
	if network == "" || !listenerAccessAllowed(kind, protocol, path != nil, required) {
		return false
	}
	address, bound := listener["listen"]
	if !bound {
		return kind == "wireguard" && protocol["peer_client_chain"] != nil
	}
	bind, err := netip.ParseAddrPort(nativeString(address))
	if err != nil || bind.Addr().Zone() != "" || bind.Port() < 1024 {
		return false
	}
	ip := bind.Addr().Unmap()
	switch kind {
	case "xhttp":
		if !ip.IsLoopback() && !ip.IsPrivate() {
			return false
		}
	case "socks", "mixed", "http":
		if !ip.IsLoopback() {
			return false
		}
	}
	socket := network + ":" + strconv.Itoa(int(bind.Port()))
	if sockets[socket] {
		return false
	}
	sockets[socket] = true
	return true
}

// Only expose transports whose host sockets Node can account for.
func listenerNetwork(kind, transport string) string {
	switch kind {
	case "wireguard":
		if transport == "" || transport == "udp" {
			return "udp"
		}
	case "hysteria2", "tuic":
		if transport == "quic" {
			return "udp"
		}
	case "xhttp":
		if transport == "quic" {
			return "udp"
		}
		fallthrough
	case "mixed", "socks", "http", "shadowsocks", "trojan", "vmess", "vless", "anytls", "naive", "snell", "tls":
		if transport == "" || transport == "tcp" {
			return "tcp"
		}
	}
	return ""
}

// Prevent an operator listener from inheriting managed identities or
// opening an anonymous local proxy. Core validates protocol settings.
func listenerAccessAllowed(kind string, protocol map[string]any, managed bool, required map[string]int) bool {
	switch kind {
	case "xhttp":
		return managed
	case "mixed", "socks", "http":
		if raw, present := protocol["users"]; present {
			users, ok := raw.([]any)
			return required["proxy_users"] == 1 && ok && len(users) > 0 &&
				protocol["username"] == nil && protocol["password"] == nil
		}
		return nativeString(protocol["username"]) != "" && nativeString(protocol["password"]) != ""
	default:
		return true
	}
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
