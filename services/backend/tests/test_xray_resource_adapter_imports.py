"""Xray SQL adapters are importable independently of HTTP composition."""

import subprocess
import sys
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[1]
ADAPTER = "app.xray_resources.adapters"
ROUTER = "app.routers.node_xray_resources_http"
CONTROL_ADAPTER = "app.xray_control.adapters"
CONTROL_ROUTER = "app.routers.node_xray_http"
RESULT_ADAPTER = "app.node_core_results.adapters"
IMPORT_TIMEOUT = 90  # A cold HTTP import can exceed 30 seconds in parallel local/CI runs.


@pytest.mark.parametrize("first", [ADAPTER, ROUTER])
def test_xray_resource_import_order_preserves_adapter_and_refresh_wiring(first):
    command = """
import sys
from importlib import import_module

adapter_name, router_name, first = sys.argv[1:]
import_module(first)
if first == adapter_name:
    assert "app.routers" not in sys.modules
adapter = import_module(adapter_name)
composition = import_module(router_name)
compat = import_module("app.routers.node_xray_resources")
assert isinstance(composition.sql_xray_documents(None), adapter.SQLDocuments)
assert compat.queue_xray_refresh is adapter.queue_xray_refresh
"""
    subprocess.run([sys.executable, "-c", command, ADAPTER, ROUTER, first], cwd=BACKEND,
                   capture_output=True, check=True, timeout=IMPORT_TIMEOUT)


@pytest.mark.parametrize("first", [CONTROL_ADAPTER, CONTROL_ROUTER])
def test_xray_control_import_order_preserves_profile_and_delivery_wiring(first):
    command = """
import sys
from importlib import import_module

adapter_name, router_name, first = sys.argv[1:]
import_module(first)
if first == adapter_name:
    assert "app.routers" not in sys.modules
adapter = import_module(adapter_name)
composition = import_module(router_name)
resources = import_module("app.routers.node_xray_resources")
profile = composition.sql_profile_guard(None, None)
agent = composition.sql_agent_exchange(None)
assert isinstance(profile, adapter.SQLProfileGuard)
assert profile.read_saved is resources.editor_core_json
assert profile.hydrate_saved is resources.node_facing_editor_core_json
assert isinstance(agent, adapter.SQLAgentExchange)
assert agent.hydrate_desired is resources.materialize_node_xray_config
assert agent.read_certificates is resources.agent_tls_material
"""
    subprocess.run([sys.executable, "-c", command, CONTROL_ADAPTER, CONTROL_ROUTER, first], cwd=BACKEND,
                   capture_output=True, check=True, timeout=IMPORT_TIMEOUT)


def test_xray_result_adapter_import_does_not_initialize_router_package():
    command = """
import sys
from importlib import import_module

adapter = import_module(sys.argv[1])
assert hasattr(adapter, "SQLResultStore")
assert "app.routers" not in sys.modules
"""
    subprocess.run([sys.executable, "-c", command, RESULT_ADAPTER], cwd=BACKEND,
                   capture_output=True, check=True, timeout=IMPORT_TIMEOUT)

@pytest.mark.parametrize("first", ["app.node_binary_transport.adapters", "app.routers.node_control_ws"])
def test_wss_private_materialization_has_no_router_dependency(first):
    command = """
import sys
from importlib import import_module

first, = sys.argv[1:]
import_module(first)
control = import_module("app.node_binary_transport.adapters")
backend = import_module("app.xray_resources.adapters")
session = control.AgentBinarySession("fixture", "synthetic-only")
exchange = session._xray_exchange(None)
assert session._xray_exchange is backend.sql_agent_exchange
assert exchange.hydrate_desired is backend.materialize_node_xray_config
assert exchange.read_certificates is backend.agent_tls_material
if first == "app.node_binary_transport.adapters":
    assert "app.routers" not in sys.modules
router = import_module("app.routers.node_control_ws")
assert router.sql_agent_exchange is backend.sql_agent_exchange
"""
    subprocess.run([sys.executable, "-c", command, first], cwd=BACKEND,
                   capture_output=True, check=True, timeout=IMPORT_TIMEOUT)

