"""Hash format and constant-time verification for WayLane API keys."""

import base64
import hashlib
import hmac

API_KEY_HASH_VERSION = "v1"
API_KEY_SHA256_ALGORITHM = "sha256"
API_KEY_LOOKUP_BYTES = 16


def api_key_lookup_id(raw_api_key: str) -> str:
    digest = hashlib.sha256(raw_api_key.encode("utf-8")).digest()[:API_KEY_LOOKUP_BYTES]
    return base64.urlsafe_b64encode(digest).decode("ascii").rstrip("=")


def hash_api_key(raw_api_key: str) -> str:
    lookup_id = api_key_lookup_id(raw_api_key)

    hash_hex = _sha256_api_key_digest(raw_api_key)
    return f"{API_KEY_HASH_VERSION}${lookup_id}${API_KEY_SHA256_ALGORITHM}${hash_hex}"


def _sha256_api_key_digest(raw_api_key: str) -> str:
    return hashlib.sha256(raw_api_key.encode("utf-8")).hexdigest()


def verify_api_key(raw_api_key: str, stored_hash: str) -> bool:
    parts = stored_hash.split("$")

    if len(parts) != 4:
        return False

    version, lookup_id, algorithm, hash_hex = parts
    if version != API_KEY_HASH_VERSION or algorithm != API_KEY_SHA256_ALGORITHM:
        return False
    if not hmac.compare_digest(lookup_id, api_key_lookup_id(raw_api_key)):
        return False

    return hmac.compare_digest(_sha256_api_key_digest(raw_api_key), hash_hex)
