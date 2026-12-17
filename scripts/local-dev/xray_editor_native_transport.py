"""Private test transport only: run the verified native binary in lieu of rootless OCI.

The production Node still constructs, validates, waits for, and reports each
deployment. This adapter does not generate desired-state or success receipts.
Do not install this as a docker executable: it requires the test namespace.
"""

import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

BINARY = Path(os.environ["WL_XRAY_FIXTURE_BINARY"])
STATE = Path(os.environ["WL_XRAY_FIXTURE_DIR"])
PID = STATE / "native.pid"
IMAGE = "ghcr.io/xtls/xray-core:26.10.21"
NAME = "waylane-xray"


def guard():
    uid = Path("/proc/self/uid_map").read_text().split()
    if not (os.geteuid() == 0 and len(uid) == 3 and uid[0] == "0" and uid[1] != "0" and uid[2] == "1"):
        raise ValueError("private single-user namespace required")
    # sysfs on WSL may be mounted by the outer namespace. Use this process's
    # actual kernel interface inventory rather than the inherited sysfs view.
    interfaces = {s.split(":")[0].strip() for s in Path("/proc/net/dev").read_text().splitlines() if ":" in s}
    if interfaces != {"lo"}:
        raise ValueError("private network namespace required")
    if not (STATE.is_absolute() and STATE.is_dir() and BINARY.is_absolute() and BINARY.is_file()):
        raise ValueError("invalid isolated fixture resources")


def running():
    if not PID.exists():
        return None
    proc = int(PID.read_text())
    executable = Path(f"/proc/{proc}/exe")
    try:
        return proc if executable.resolve(strict=True) == BINARY.resolve(strict=True) else None
    except FileNotFoundError:
        return None


def config_for(args):
    mounts = [
        value
        for value in args
        if value.startswith("type=bind,source=")
        and value.endswith(",target=/usr/local/etc/xray/config.json,readonly")
    ]
    if len(mounts) != 1 or args.count(IMAGE) != 1:
        raise ValueError("unexpected child image or mounts")
    cfg = Path(mounts[0].split(",")[1].removeprefix("source=")).resolve(strict=True)
    if not cfg.is_relative_to(STATE) or cfg.name not in {"candidate.json", "config.json"}:
        raise ValueError("unowned configuration")
    shape = json.loads(cfg.read_bytes())
    rows = shape["inbounds"]
    ports = {int(os.environ[k]) for k in ("WL_XRAY_PORT_A", "WL_XRAY_PORT_B")}
    if (
        len(rows) != 1
        or rows[0].get("listen") != "127.0.0.1"
        or rows[0].get("port") not in ports
        or rows[0].get("protocol") != "http"
    ):
        raise ValueError("only fixture loopback HTTP listeners allowed")
    if shape["api"]["listen"] != "/run/waylane-xray/control.sock":
        raise ValueError("expected private Unix control socket")
    return cfg


def command(args):
    guard()
    if args[:2] != ["--host", "unix:///run/user/1000/docker.sock"]:
        raise ValueError("only Node's test-private endpoint accepted")
    op, *args = args[2:]
    if op == "pull" and args == [IMAGE]:
        return 0  # exact native asset was verified by the launcher
    if op == "run":
        cfg = config_for(args)
        tail = args[args.index(IMAGE) + 1 :]
        if "--rm" in args and tail == ["run", "-test", "-config", "/usr/local/etc/xray/config.json"]:
            return subprocess.run([BINARY, "run", "-test", "-config", cfg], check=False).returncode
        if not (
            args[:3] == ["-d", "--name", NAME]
            and tail == ["run", "-config", "/usr/local/etc/xray/config.json"]
        ):
            raise ValueError("unknown fixture command")
        if running():
            return 1
        Path("/run/waylane-xray").mkdir(mode=0o700, exist_ok=True)
        with (STATE / "native.log").open("ab") as log:
            child = subprocess.Popen(
                [BINARY, "run", "-config", cfg],
                stdin=subprocess.DEVNULL,
                stdout=log,
                stderr=log,
                start_new_session=True,
            )
        PID.write_text(str(child.pid))
        return 0
    if op in {"stop", "rm"} and args in (["-t", "5", NAME], [NAME], ["-f", NAME]):
        pid = running()
        if pid is None:
            print("No such container", file=sys.stderr)
            return 1
        os.kill(pid, signal.SIGTERM)
        end = time.monotonic() + 4
        while running() and time.monotonic() < end:
            time.sleep(0.025)
        return int(running() is not None)
    if op == "inspect" and args == ["--format", "{{.State.Running}}", NAME]:
        print("true" if running() else "false")
        return 0
    if (
        op == "exec"
        and args[:5] == [NAME, "/usr/local/bin/xray", "api", "statsquery", "-s"]
        and args[5:]
        == [
            "unix:/run/waylane-xray/control.sock",
            "-pattern",
            "user>>>",
            "-reset=false",
        ]
    ):
        return subprocess.run([BINARY, *args[2:]], check=False).returncode
    raise ValueError("non-fixture command rejected")


if __name__ == "__main__":
    try:
        sys.exit(command(sys.argv[1:]))
    except (OSError, ValueError, KeyError) as exc:
        print(type(exc).__name__ + ": " + str(exc), file=sys.stderr)
        sys.exit(1)
