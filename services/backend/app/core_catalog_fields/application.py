"""Execute one scoped native mutation against a revision-fenced document."""

from .domain import FieldChange, FieldConflict
from .ports import FieldStore


async def edit_field[Snapshot](
    store: FieldStore[Snapshot],
    config_id: str,
    revision: int,
    change: FieldChange,
    *,
    stale_message: str,
    keep_unchanged: bool,
) -> dict:
    document = await store.load(config_id)
    if document is None or document.revision != revision:
        raise FieldConflict(stale_message)
    original = store.decode(document)
    updated = change(original)
    if keep_unchanged and updated == original:
        return {"id": document.id, "revision": revision, "unchanged": True}
    return await store.save(document, updated)
