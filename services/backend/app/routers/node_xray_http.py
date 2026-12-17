"""Compose Xray control and translate the same HTTP status/detail contract."""

from contextlib import contextmanager

from fastapi import HTTPException

from app.xray_control.adapters import SQLAgentExchange, SQLControlState, SQLProfileGuard
from app.xray_control.application import XrayAgent, XrayControl
from app.xray_control.domain import AgentReport, Change, Deploy, InvalidConfiguration, StateConflict


@contextmanager
def xray_control(db, validate_deploy):
    try:
        yield XrayControl(SQLControlState(db), SQLProfileGuard(db, validate_deploy), "26.10.21")
    except StateConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except InvalidConfiguration as exc:
        raise HTTPException(422, str(exc)) from exc


def desired_change(node, body):
    return Change(str(node), body.action, body.expected_generation, body.image_version, body.config, body.region)


def editor_deploy(node, body):
    return Deploy(str(node), body.core_id, body.expected_generation, body.image_version)


@contextmanager
def xray_agent(db):
    try:
        yield XrayAgent(SQLAgentExchange(db))
    except StateConflict as exc:
        raise HTTPException(409, str(exc)) from exc


def agent_report(body):
    return AgentReport(str(body.node_uuid), body.generation, body.status, body.error)
