"""Compose node registry settings and preserve existing HTTP failures."""

from contextlib import contextmanager

from fastapi import HTTPException

from app.node_oci_settings.adapters import SQLRegistryStore
from app.node_oci_settings.application import RegistrySettings
from app.node_oci_settings.domain import Change, InvalidRegistry, NodeMissing, RegistryConflict
from app.node_oci_settings.domain.images import GHCR_NODE_REPOSITORY


@contextmanager
def settings(db):
    try:
        yield RegistrySettings(SQLRegistryStore(db), GHCR_NODE_REPOSITORY, 16)
    except NodeMissing as exc:
        raise HTTPException(404, str(exc)) from exc
    except RegistryConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except InvalidRegistry as exc:
        raise HTTPException(422, str(exc)) from exc


async def public_registry_list(db, node):
    with settings(db) as service:
        return await service.listing(str(node))


async def save_node_registry(db, node, body):
    if body.repository == GHCR_NODE_REPOSITORY:
        raise HTTPException(422, "Configure GHCR once in the panel registry settings")
    with settings(db) as service:
        return await service.save(Change(str(node), body.repository, body.username, body.password, body.set_default))


async def select_default_registry(db, node, body):
    with settings(db) as service:
        return await service.select(str(node), body.repository)


async def delete_node_registry(db, node, body):
    with settings(db) as service:
        return await service.remove(str(node), body.repository)
