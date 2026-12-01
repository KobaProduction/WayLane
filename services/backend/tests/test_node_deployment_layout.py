"""Git-owned WayLane Node deployment sources remain independent and synchronized."""

from copy import deepcopy
import json
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[3]
MODES = ("classic", "discovery")


def _read(path: str) -> dict:
    return yaml.safe_load((ROOT / path).read_text())


def test_node_deployments_are_outside_service_source_and_have_single_entrypoints():
    for obsolete in (
        "docker-compose.node.yaml",
        "docker-compose.node.classic.yaml",
        "docker-compose.node.classic.coolify.yaml",
        "docker-compose.node.discovery.yaml",
        "docker-compose.node.discovery.coolify.yaml",
    ):
        assert not (ROOT / "services/node" / obsolete).exists()

    assert (ROOT / "deploy/node/README.md").is_file()
    for mode in MODES:
        deployment = ROOT / "deploy/node" / mode
        assert {p.name for p in deployment.iterdir() if p.is_file()} == {
            "docker-compose.yaml",
            "docker-compose.coolify.yaml",
        }
        text = (ROOT / "deploy/node/README.md").read_text()
        assert "manual deployment only" in text
        assert "Watch Paths" in text
        assert "automatically replace the Agent" in text
        assert "Base Directory" in text and f"/deploy/node/{mode}" in text
        assert "/docker-compose.coolify.yaml" in text


def test_stable_agent_owns_bootstrap_and_node_is_independently_updatable():
    agent = ROOT / "services/agent"
    node = ROOT / "services/node"
    assert (agent / "bootstrap.sh").is_file()
    assert (agent / "bootstrap.Dockerfile").is_file()
    assert "sh -n bootstrap.sh" in (agent / "verify.sh").read_text()
    bootstrap = (agent / "bootstrap.Dockerfile").read_text()
    assert "COPY services/agent/bootstrap.sh" in bootstrap
    image = (agent / "agent.Dockerfile").read_text()
    assert "COPY services/agent/*.go" in image
    assert "COPY services/node/*.go" in image, "Agent installer must seed its first Node"
    assert (agent / "node-seed.Dockerfile").is_file()
    assert (node / "main.go").is_file()
    assert (node / "node.Dockerfile").is_file()
    assert "FROM docker:29.5-cli" in (node / "node.Dockerfile").read_text()
    assert "NODE_MANAGED_BY_AGENT" in (node / "main.go").read_text()
    assert not (node / "runtime.go").exists(), "Only Agent may start embedded rootless Docker"
    assert not (node / "bootstrap.Dockerfile").exists()
    assert not (node / "bootstrap.sh").exists()
    assert not (node / "cmd/node").exists()


def test_classic_and_discovery_share_identical_node_runtime_and_security():
    bases = []
    for mode in MODES:
        source = _read(f"deploy/node/{mode}/docker-compose.yaml")
        assert set(source) == {"services", "volumes"}, "No fixed project name or unrelated x-fields"
        assert set(source["services"]) == {"bootstrap", "agent"}
        assert set(source["volumes"]) == {"agent-state", "rootless-data", "rootless-run"}
        bootstrap, agent = source["services"]["bootstrap"], source["services"]["agent"]
        assert bootstrap["privileged"] is True and bootstrap["restart"] == "no"
        assert bootstrap["network_mode"] == "none"
        assert agent["network_mode"] == "host", "Public core TCP/UDP must not be behind isolated outer NAT"
        assert agent["user"] == "1000:1000" and not agent.get("privileged")
        assert agent["depends_on"]["bootstrap"]["condition"] == "service_completed_successfully"
        assert "ports" not in agent and "ports" not in bootstrap
        assert agent["cap_drop"] == ["ALL"]
        assert agent["security_opt"] == [
            "seccomp=unconfined", "apparmor=rootlesskit", "systempaths=unconfined",
        ], "rootless nested OCI requires unmasked /proc without broadening host privileges"
        assert "apparmor=unconfined" not in agent["security_opt"]
        assert agent["read_only"] is True
        healthcheck = " ".join(agent["healthcheck"]["test"])
        assert "waylane-node-runtime" in healthcheck
        assert ".State.Status" in healthcheck
        assert "running node" in healthcheck
        assert agent["healthcheck"]["start_period"] == "120s"
        assert any(
            isinstance(v, dict) and v["source"] == "/etc/hostname"
            and v["target"] == "/etc/waylane/host-hostname" and v["read_only"]
            for v in agent["volumes"]
        )
        assert not any("/var/run/docker.sock" in str(v) for v in agent["volumes"])
        for unit, dockerfile in (("agent", "services/agent/agent.Dockerfile"), (
            "bootstrap", "services/agent/bootstrap.Dockerfile",
        )):
            build = source["services"][unit]["build"]
            assert build["dockerfile"] == dockerfile
            assert (ROOT / "deploy/node" / mode / build["context"]).resolve() == ROOT.resolve()
        env = agent["environment"]
        assert env["CONTROL_PANEL_URL"] == "${CONTROL_PANEL_URL:?}"
        assert not {"DEV_ALLOW_HTTP", "AWG_EXPERIMENTAL_DEV", "WAYLANE_XRAY_STATS_READONLY"} & env.keys()
        assert "CONTROL_TRANSPORT" not in env and "GRPC_TARGET" not in env
        assert "NODE_NAME" not in env
        required = "NODE_TOKEN" if mode == "classic" else "DISCOVERY_TOKEN"
        empty = "DISCOVERY_TOKEN" if mode == "classic" else "NODE_TOKEN"
        assert env[required] == "${" + required + ":?}"
        assert env[empty] == ""
        normalized = deepcopy(source)
        normalized["services"]["agent"]["environment"]["NODE_TOKEN"] = "CREDENTIAL"
        normalized["services"]["agent"]["environment"]["DISCOVERY_TOKEN"] = "CREDENTIAL"
        bases.append(normalized)
    assert bases[0] == bases[1], "Classic and Discovery runtime/security settings diverged"


def test_coolify_adapters_extend_own_generic_compose_and_redeclare_inputs():
    for mode in MODES:
        doc = _read(f"deploy/node/{mode}/docker-compose.coolify.yaml")
        assert set(doc) == {"services", "volumes"}
        assert set(doc["services"]) == {"bootstrap", "agent"}
        assert set(doc["volumes"]) == {"agent-state", "rootless-data", "rootless-run"}
        bootstrap, agent = doc["services"]["bootstrap"], doc["services"]["agent"]
        for name, service in (("bootstrap", bootstrap), ("agent", agent)):
            assert service["extends"] == {"file": "./docker-compose.yaml", "service": name}
        # Raw Coolify mode preserves host/none network_mode and Docker
        # Compose must accept this adapter without Coolify-only keys.
        assert set(bootstrap) == {"extends"}
        assert "exclude_from_hc" not in bootstrap
        assert "network_mode" not in bootstrap and "networks" not in bootstrap
        env = agent["environment"]
        assert env["CONTROL_PANEL_URL"] == "${CONTROL_PANEL_URL:?}"
        assert not {"DEV_ALLOW_HTTP", "AWG_EXPERIMENTAL_DEV", "WAYLANE_XRAY_STATS_READONLY"} & env.keys()
        assert env["NODE_TOKEN"] == ("${NODE_TOKEN:?}" if mode == "classic" else "")
        assert env["DISCOVERY_TOKEN"] == ("${DISCOVERY_TOKEN:?}" if mode == "discovery" else "")
        assert "CONTROL_TRANSPORT" not in env and "GRPC_DEV_INSECURE" not in env

def test_first_xray_demo_is_loopback_only_and_tcp_only():
    example = json.loads((ROOT / "deploy/node/examples/xray-loopback-socks5.json").read_text())
    assert set(example) == {"log", "inbounds", "outbounds"}
    assert len(example["inbounds"]) == 1
    inbound = example["inbounds"][0]
    assert inbound["tag"] == "waylane-local-socks-demo"
    assert inbound["listen"] == "127.0.0.1"
    assert inbound["port"] == 18443 and inbound["port"] >= 1024
    assert inbound["protocol"] == "socks"
    assert inbound["settings"] == {"auth": "noauth", "udp": False}
    assert example["outbounds"] == [{"tag": "direct", "protocol": "freedom"}]
