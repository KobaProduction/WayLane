import io
import zipfile

from app.models.subscription import SubscriptionInboundData

from .base import BaseSubscription

_AWG_INTERFACE_FIELDS = {
        "jc": "Jc", "jmin": "Jmin", "jmax": "Jmax",
        "s1": "S1", "s2": "S2", "s3": "S3", "s4": "S4",
        "h1": "H1", "h2": "H2", "h3": "H3", "h4": "H4",
        "i1": "I1", "i2": "I2", "i3": "I3", "i4": "I4", "i5": "I5",
        "header_protection_key": "HeaderProtectionKey",
        "content_padding_addition": "ContentPaddingAddition",
        "rekey_after_time": "RekeyAfterTime",
        "rekey_timeout": "RekeyTimeout",
        "reject_after_time": "RejectAfterTime",
        "keepalive_timeout": "KeepaliveTimeout",
        "max_handshake_attempts": "MaxHandshakeAttempts",
        "random_trailers": "RandomTrailers",
        "disable_cookies": "DisableCookies",
    }

class WireGuardConfiguration(BaseSubscription):
    def __init__(self):
        self.proxy_remarks = []
        self.configs: list[tuple[str, str]] = []

    def _render_config(self, config_dict: dict[str, dict[str, str]]) -> str:
        """Render a structured dictionary to WireGuard .conf format."""
        output = []
        for section, params in config_dict.items():
            output.append(f"[{section}]")
            for key, value in params.items():
                if value is not None:
                    output.append(f"{key} = {value}")
            output.append("")
        return "\n".join(output).strip()

    def add(self, remark: str, address: str, inbound: SubscriptionInboundData, settings: dict):
        components = self._build_wireguard_components(remark, address, inbound, settings)
        if not components:
            return
        payload = components["payload"]
        interface = self._interface_fields(components, inbound.wireguard_amnezia)
        peer = self._peer_fields(address, inbound.port, payload)
        content = self._render_config({"Interface": interface, "Peer": peer})
        self.configs.append((components["remark"], content))

    @staticmethod
    def _interface_fields(components: dict, awg: dict | None) -> dict:
        payload = components["payload"]
        values = {"PrivateKey": components["private_key"], "Address": ", ".join(components["peer_ips"])}
        if mtu := payload.get("mtu"):
            values["MTU"] = str(mtu)
        if reserved := payload.get("reserved"):
            values["Reserved"] = str(reserved)
        if dns_servers := payload.get("dns"):
            values["DNS"] = dns_servers.replace(",", ", ") if isinstance(dns_servers, str) else ", ".join(dns_servers)
        if awg is not None:
            values.update(WireGuardConfiguration._amnezia_fields(awg))
        return values

    @staticmethod
    def _amnezia_fields(awg: dict) -> dict:
        # Legacy WireGuard profiles never receive Amnezia-specific parameters.
        values = {}
        for name, label in _AWG_INTERFACE_FIELDS.items():
            value = awg.get(name)
            if value is None or value is False or value == "" or value == 0:
                continue
            values[label] = "on" if value is True else str(value)
        return values

    @staticmethod
    def _peer_fields(address: str, port: int, payload: dict) -> dict:
        values = {
            "PublicKey": payload["publickey"],
            "AllowedIPs": payload["allowedips"].replace(",", ", "),
            "Endpoint": f"{address}:{port}",
        }
        if preshared_key := payload.get("presharedkey"):
            values["PresharedKey"] = preshared_key
        if keepalive := payload.get("keepalive"):
            values["PersistentKeepalive"] = str(keepalive)
        return values

    def render(self) -> bytes:
        zip_buffer = io.BytesIO()
        with zipfile.ZipFile(zip_buffer, "w", zipfile.ZIP_DEFLATED) as zip_file:
            for remark, config_content in self.configs:
                hostname = remark.replace(" ", "_").replace("/", "_")
                filename = f"{hostname}.conf"
                zip_file.writestr(filename, config_content)

        zip_buffer.seek(0)
        return zip_buffer.getvalue()
