"""Save and apply named BlazeCore documents without exposing their credentials."""

from sqlalchemy.ext.asyncio import AsyncSession

from app.core_configs_catalog import repository
from app.core_configs_catalog.domain import configuration_name
from app.node_blazecore_native import (
    BlazeNativeEditorInput,
    decode_native_entries,
    set_native_editor,
)
from app.node_blazecore_xhttp_publication import decode_xhttp_publications


class SavedConfigurationError(ValueError):
    """An expected snapshot or revision precondition failed."""


async def capture_node_configuration(db: AsyncSession, node_uuid: str, name: str) -> dict:
    name = configuration_name(name)
    current = await repository.node_snapshot(db, node_uuid)
    if (not current or current["status"] != "applied"
            or current["revision"] != current["applied_revision"]
            or not current["encrypted_native_config"]):
        raise SavedConfigurationError("Node must have an applied native BlazeCore profile")
    # Copy protected ciphertext, not decrypted source/peer credentials.
    return await repository.save_snapshot(db, name, current)


async def apply_saved_configuration(
    db: AsyncSession, node_uuid: str, config_id: str, *,
    expected_generation: int, expected_profile_revision: int,
    expected_config_revision: int,
) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None:
        raise SavedConfigurationError("Saved BlazeCore configuration was not found")
    if row["revision"] != expected_config_revision:
        raise SavedConfigurationError("Saved configuration changed; reload before applying")
    entries = decode_native_entries(row["encrypted_native_config"])
    publications = decode_xhttp_publications(row["encrypted_xhttp_publications"])
    body = BlazeNativeEditorInput(
        expected_generation=expected_generation, expected_revision=expected_profile_revision,
        entries=entries, publications=publications,
    )
    # Existing owner CAS + Node preflight pipeline is reused unchanged.
    return await set_native_editor(db, node_uuid, body,
                                   source_config_id=config_id,
                                   source_config_revision=row["revision"])
