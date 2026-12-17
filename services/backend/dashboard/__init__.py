import atexit
import os
import re
import subprocess
from pathlib import Path

from fastapi.staticfiles import StaticFiles

from app import on_shutdown, on_startup
from config import dashboard_settings, runtime_settings, server_settings

base_dir = Path(__file__).parent
build_dir = base_dir / "build"
statics_dir = build_dir / "statics"
NO_CACHE_FILENAMES = {"index.html", "404.html", "sw.js", "manifest.webmanifest"}
HASHED_ASSET_RE = re.compile(r".+-[A-Za-z0-9_-]{6,}\.[A-Za-z0-9]+$")


class DashboardStaticFiles(StaticFiles):
    def file_response(self, full_path, stat_result, scope, status_code=200):
        response = super().file_response(full_path, stat_result, scope, status_code)
        file_name = Path(full_path).name

        if file_name in NO_CACHE_FILENAMES:
            response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
            response.headers["Pragma"] = "no-cache"
            response.headers["Expires"] = "0"
        elif HASHED_ASSET_RE.match(file_name):
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        else:
            response.headers.setdefault("Cache-Control", "public, max-age=3600")

        return response


def build_api_interface():
    return subprocess.Popen(
        ["bun", "run", "wait-port-gen-api"],
        env={**os.environ, "UVICORN_PORT": str(server_settings.port)},
        cwd=base_dir,
        stdout=subprocess.DEVNULL,
    )


def build():
    proc = subprocess.Popen(
        ["bun", "run", "build", "--outDir", build_dir, "--assetsDir", "statics"],
        env={**os.environ, "VITE_BASE_API": dashboard_settings.vite_base_api},
        cwd=base_dir,
    )
    proc.wait()
    with open(build_dir / "index.html", "r") as file:
        html = file.read()
    with open(build_dir / "404.html", "w") as file:
        file.write(html)


def _stop_child(proc):
    if proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


def run_dev():
    generator = build_api_interface()
    try:
        vite = subprocess.Popen(
            ["bun", "run", "dev", "--base", os.path.join(dashboard_settings.path, "")],
            env={**os.environ, "VITE_BASE_API": dashboard_settings.vite_base_api, "DEBUG": "false"},
            cwd=base_dir,
        )
    except BaseException:
        _stop_child(generator)
        raise

    def stop_dev():
        atexit.unregister(stop_dev)
        try:
            _stop_child(vite)
        finally:
            _stop_child(generator)

    atexit.register(stop_dev)
    return stop_dev


def run_build(app):
    if getattr(app.state, "waylane_dashboard_mounted", False):
        return
    # WayLane builds the frontend in its own repository. Do not compile UI at
    # backend startup: runtime images deliberately do not include Bun/Node.
    if not (build_dir / "index.html").is_file() or not statics_dir.is_dir():
        # Standalone API images intentionally omit the frontend. A separately
        # deployed web application owns the dashboard route in this topology.
        # Keep the previous combined deployment available when assets exist.
        import logging

        logging.getLogger(__name__).info(
            "Dashboard assets absent; running WayLane API without embedded frontend"
        )
        return

    app.mount(dashboard_settings.path, DashboardStaticFiles(directory=build_dir, html=True), name="dashboard")
    app.mount("/statics/", DashboardStaticFiles(directory=statics_dir, html=True), name="statics")
    app.state.waylane_dashboard_mounted = True


def setup_dashboard(app, *, register=on_startup, register_shutdown=None):
    stop_dev = None

    @register
    def run_dashboard():
        nonlocal stop_dev
        if runtime_settings.debug:
            stop_dev = run_dev()
        else:
            run_build(app)

    def shutdown_dashboard():
        nonlocal stop_dev
        if stop_dev is not None:
            close, stop_dev = stop_dev, None
            close()

    if register_shutdown is None:
        on_shutdown(shutdown_dashboard)
    else:
        register_shutdown(shutdown_dashboard, requires=run_dashboard)
