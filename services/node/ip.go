package main

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync/atomic"
	"time"
)

// The interface scan by itself misses the public egress IP behind NAT and
// Docker Desktop. The HTTPS probes are advisory metadata, NEVER an authority
// for inbound reachability, node identity or subscription route rewrites.
func probePublicIP(ctx context.Context, client *http.Client, endpoint string, wantIPv6 bool) string {
	parsed, err := url.Parse(endpoint)
	if err != nil || parsed.Scheme != "https" || parsed.User != nil {
		return ""
	}
	timeoutCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(timeoutCtx, http.MethodGet, endpoint, nil)
	if err != nil {
		return ""
	}
	resp, err := client.Do(req)
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK || resp.Request.URL.Hostname() != parsed.Hostname() {
		return ""
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 65))
	if err != nil || len(data) > 64 {
		return ""
	}
	ip := net.ParseIP(strings.TrimSpace(string(data)))
	if ip == nil || !ip.IsGlobalUnicast() || ip.IsPrivate() || ip.IsLoopback() ||
		ip.IsLinkLocalUnicast() {
		return ""
	}
	if wantIPv6 && ip.To4() != nil || !wantIPv6 && ip.To4() == nil {
		return ""
	}
	return ip.String()
}

func reportPublicIP(ctx context.Context, client *http.Client) (string, string) {
	ipv4, ipv6 := reportIP()
	// An external service sees NAT egress instead of the container interface.
	// On lookup failure fall back to globally routable interface observations;
	// the backend retains the last valid value if both methods fail.
	if observed := probePublicIP(ctx, client, "https://api.ipify.org", false); observed != "" {
		ipv4 = observed
	}
	if observed := probePublicIP(ctx, client, "https://api6.ipify.org", true); observed != "" {
		ipv6 = observed
	}
	return ipv4, ipv6
}

type publicAddresses struct{ ipv4, ipv6 string }

var currentAddresses atomic.Pointer[publicAddresses]

func observePublicAddresses(ctx context.Context) {
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	ticker := time.NewTicker(15 * time.Minute)
	defer ticker.Stop()
	for {
		v4, v6 := reportPublicIP(ctx, client)
		currentAddresses.Store(&publicAddresses{v4, v6})
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func addPublicAddresses(payload map[string]any) {
	addresses := currentAddresses.Load()
	if addresses == nil {
		return
	}
	if addresses.ipv4 != "" {
		payload["reported_ipv4"] = addresses.ipv4
	}
	if addresses.ipv6 != "" {
		payload["reported_ipv6"] = addresses.ipv6
	}
}

// Return the addresses in the Node network namespace, including multiple
// private interfaces. An address observed by the Panel may be a proxy.
func internalAddresses() []string {
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		return []string{}
	}
	return privateAddresses(addrs)
}

func privateAddresses(addrs []net.Addr) []string {
	ips := []string{}
	seen := map[string]bool{}
	for _, addr := range addrs {
		network, ok := addr.(*net.IPNet)
		if !ok || !network.IP.IsPrivate() || !network.IP.IsGlobalUnicast() {
			continue
		}
		value := network.IP.String()
		if !seen[value] {
			seen[value] = true
			ips = append(ips, value)
			if len(ips) == 32 {
				break
			}
		}
	}
	return ips
}
