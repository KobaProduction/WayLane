"""Principal and generation identity for a targeted apply receipt."""

import json
from uuid import UUID, uuid5

_RECEIPT_NAMESPACE = UUID("dcc373ec-e52e-4d97-b326-35918c3872b3")


def principal_receipt_key(
    actor_id: int, actor_name: str, api_key_id: int | None,
    operation: UUID, node: UUID, core: int, revision: int, generation: int,
) -> UUID:
    identity = [actor_id, actor_name, api_key_id, str(operation), str(node), core, revision, generation]
    return uuid5(_RECEIPT_NAMESPACE, json.dumps(identity, ensure_ascii=True, separators=(",", ":")))
