"""Synthetic native Xray WireGuard fixtures, not a standalone backend."""


def xray_wireguard(tag, private_key, addresses, *, port=51820, mtu=1420):
    return {
        "inbounds": [{
            "tag": tag, "protocol": "wireguard", "port": port,
            "settings": {"secretKey": private_key, "address": addresses, "peers": [], "mtu": mtu},
        }],
        "outbounds": [{"tag": "direct", "protocol": "freedom"}],
    }
