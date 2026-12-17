"""Compose node resource ports and map preconditions without touching route ACLs."""

from contextlib import contextmanager

from fastapi import HTTPException

from app.xray_admission_projection.domain import MAX_MANAGED_INBOUNDS, SUPPORTED_PROTOCOLS
from app.xray_inbound_accounts.domain import replace_inbound_users
from app.xray_resources.adapters import SQLCertificateBindings, SQLDocuments, SQLResources
from app.xray_resources.application import XrayCertificates, XrayResources
from app.xray_resources.domain import Conflict, InvalidResource, ResourceMissing, TLSBinding

from .node_xray_resources import replace_routing, routing_from_editor


@contextmanager
def _resource_errors():
    try:
        yield
    except Conflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except InvalidResource as exc:
        raise HTTPException(422, str(exc)) from exc
    except ResourceMissing as exc:
        raise HTTPException(404, str(exc)) from exc


def sql_xray_documents(db):
    return SQLDocuments(db, read_routing=routing_from_editor, apply_routing=replace_routing,
                        apply_users=replace_inbound_users)


@contextmanager
def xray_resources(db):
    with _resource_errors():
        yield XrayResources(SQLResources(db), sql_xray_documents(db), MAX_MANAGED_INBOUNDS, SUPPORTED_PROTOCOLS)


@contextmanager
def xray_certificates(db):
    with _resource_errors():
        yield XrayCertificates(SQLResources(db), SQLCertificateBindings(db), 1024, 256)


def tls_binding(node, tag, body):
    return TLSBinding(str(node), tag, body.expected_generation, str(body.preset_id))
