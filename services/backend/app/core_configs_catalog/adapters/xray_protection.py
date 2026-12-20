"""Keep a node-scoped protected snapshot while retaining live certificate references."""

import json
from copy import deepcopy

from cryptography.fernet import InvalidToken

from app.credential_material.adapters.deployment_key import deployment_vault
from app.tls_material.adapters.xray import hydrate_certificates

PROTECTED_FIELDS = "waylaneDocumentSecrets"


def _extract(inbound: dict) -> dict:
    settings = inbound["settings"]
    stream = inbound.get("streamSettings", {})
    secret = {}
    if "realitySettings" in stream:
        secret["realitySettings"] = stream.pop("realitySettings")
    if settings.get("clients") or inbound["protocol"] == "wireguard" or settings.get("decryption") != "none":
        secret["settings"] = settings
        inbound["settings"] = {"clients": []} if settings.get("clients") == [] else {}
    return secret


def _vault(node: str):
    return deployment_vault(context=b"waylane/xray/document/v1/" + node.encode())


def protect_document(node: str, config: dict) -> dict:
    public = deepcopy(config)
    protected = {}
    for inbound in public["inbounds"]:
        if secret := _extract(inbound):
            protected[inbound["tag"]] = secret
    if protected:
        public[PROTECTED_FIELDS] = _vault(node).encrypt(json.dumps(protected).encode()).decode("ascii")
    return public


def restore_document(node: str, public: dict) -> dict:
    config = deepcopy(public)
    token = config.pop(PROTECTED_FIELDS, None)
    if token is None:
        return config
    try:
        protected = json.loads(_vault(node).decrypt(token))
    except InvalidToken:
        raise ValueError("Invalid protected Xray document") from None
    for inbound in config["inbounds"]:
        secret = protected.pop(inbound["tag"], {})
        if "settings" in secret:
            inbound["settings"] = secret["settings"]
        if "realitySettings" in secret:
            inbound["streamSettings"]["realitySettings"] = secret["realitySettings"]
    if protected:
        raise ValueError("Protected Xray listener missing")
    return config


async def wire_document(db, node: str, public: dict) -> dict:
    config = restore_document(node, public)
    await hydrate_certificates(db, config)
    if len(json.dumps(config, ensure_ascii=False).encode()) > 512_000:
        raise ValueError("Hydrated Xray document exceeds the control limit")
    return config
