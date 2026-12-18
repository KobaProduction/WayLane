"""Synthetic ingress, not a deployment or production URL."""
import importlib.util
import json
import os
import sys
import unittest
from contextlib import contextmanager, redirect_stderr, redirect_stdout
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import StringIO
from pathlib import Path
from threading import Thread
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location("build_pair", Path(__file__).with_name("check-deployed-pair.py"))
build_pair = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(build_pair)
FRONTEND, BACKEND = "1" * 40, "2" * 40


@dataclass(frozen=True)
class Reply:
    body: object
    status: int = 200
    media_type: str = "application/json"
    cache: str | None = "no-store"
    location: str | None = None


@contextmanager
def serve(routes):
    received = []

    class SyntheticIngress(BaseHTTPRequestHandler):
        def do_GET(self):
            self._reply()

        def do_POST(self):
            self._reply()

        def _reply(self):
            received.append((self.command, self.path, self.headers.get("Authorization")))
            reply = routes.get((self.command, self.path), Reply({"error": "unexpected fixture request"}, 500))
            self.send_response(reply.status)
            self.send_header("Content-Type", reply.media_type)
            if reply.cache is not None:
                self.send_header("Cache-Control", reply.cache)
            if reply.location is not None:
                self.send_header("Location", reply.location)
            self.end_headers()
            body = reply.body if isinstance(reply.body, bytes) else json.dumps(reply.body).encode("utf-8")
            self.wfile.write(body)

        def log_message(self, *_):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), SyntheticIngress) as server:
        worker = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02})
        worker.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}", received
        finally:
            server.shutdown()
            worker.join()


def build_routes():
    return {
        ("GET", build_pair.PATHS["frontend"]): Reply({"component": "frontend", "revision": FRONTEND}),
        ("GET", build_pair.PATHS["backend"]): Reply({"component": "backend", "revision": BACKEND}),
    }


def disabled_routes():
    return {(method, path): Reply({"detail": "Not Found"}, 404) for path, method in build_pair.MCP_PATHS}


class BuildPairTests(unittest.TestCase):
    def test_components_can_legitimately_differ_if_each_is_explicit(self):
        with serve(build_routes()) as (origin, _):
            build_pair.check_revision(origin, "frontend", FRONTEND)
            build_pair.check_revision(origin, "backend", BACKEND)
            with self.assertRaisesRegex(ValueError, "does not match"):
                build_pair.check_revision(origin, "backend", FRONTEND)

    def test_unknown_html_fallback_and_cache_cannot_pass(self):
        path = build_pair.PATHS["frontend"]
        for revision, media_type, cache in (
            (None, "application/json", "no-store"),
            (FRONTEND, "text/html", "no-store"),
            (FRONTEND, "application/json", "public, max-age=60"),
        ):
            with self.subTest(revision=revision, media_type=media_type, cache=cache):
                routes = {("GET", path): Reply({"component": "frontend", "revision": revision}, media_type=media_type, cache=cache)}
                with serve(routes) as (origin, _):
                    with self.assertRaises(ValueError):
                        build_pair.check_revision(origin, "frontend", FRONTEND)

    def test_paired_cli_checks_both_exact_mcp_routes_and_bypasses_the_environment_proxy(self):
        with serve(build_routes() | disabled_routes()) as (origin, received):
            # The proxy points at the same local stand-in. If it is used, the
            # handler sees an absolute request target instead of an exact path.
            proxies = {"http_proxy": origin, "HTTP_PROXY": origin, "no_proxy": "", "NO_PROXY": ""}
            argv = ["check-deployed-pair.py", origin, "--frontend", FRONTEND, "--backend", BACKEND, "--mcp-disabled-local"]
            with patch.dict(os.environ, proxies), patch.object(sys, "argv", argv), redirect_stdout(StringIO()):
                build_pair.main()
            assert received == [
                ("GET", build_pair.PATHS["backend"], None),
                ("GET", build_pair.PATHS["frontend"], None),
                *[(method, path, None) for path, method in build_pair.MCP_PATHS],
            ]

    def test_disabled_probe_requires_literal_loopback_before_any_network_request(self):
        origins = (
            "https://example.invalid", "https://127.0.0.1:8080", "http://localhost:8080",
            "http://127.0.0.2:8080", "http://127.0.0.1:0", "http://127.0.0.1:65536",
            "http://127.0.0.1:08080", "http://127.0.0.1:8080/", "http://127.0.0.1:8080/mcp",
            "http://operator@127.0.0.1:8080", "http://127.0.0.1:8080?dev=1",
        )
        for origin in origins:
            with self.subTest(origin=origin):
                argv = [
                    "check-deployed-pair.py", origin, "--frontend", FRONTEND, "--backend", BACKEND, "--mcp-disabled-local",
                ]
                with patch.object(sys, "argv", argv), patch.object(build_pair, "_open_response") as request:
                    with redirect_stderr(StringIO()), self.assertRaises(SystemExit) as failure:
                        build_pair.main()
                    self.assertEqual(failure.exception.code, 2)
                    request.assert_not_called()

    def test_mcp_requires_direct_404_backend_json_with_exact_no_store(self):
        path, method = build_pair.MCP_PATHS[1]
        invalid = (
            Reply({"detail": "Not Found"}),
            Reply({"detail": "Not Found"}, 401),
            Reply(b"<html>not an MCP response</html>", 404, media_type="text/html"),
            Reply({"detail": "Not Found"}, 404, cache=None),
            Reply({"detail": "Not Found"}, 404, cache="public, x-no-store, max-age=60"),
            Reply(b"{bad JSON", 404),
            Reply(b" " * build_pair.BODY_LIMIT + b'{"detail":"Not Found"}', 404),
            Reply({"resource": "https://fixture.invalid/mcp", "authorization_servers": []}, 404),
        )
        for malformed in invalid:
            with self.subTest(reply=malformed):
                with serve(disabled_routes() | {(method, path): malformed}) as (origin, _):
                    with self.assertRaises(ValueError):
                        build_pair.check_mcp_disabled(origin)

    def test_redirects_are_denied_before_the_target_is_contacted(self):
        routes = build_routes() | disabled_routes()
        for method, path, callback in (
            ("GET", build_pair.PATHS["frontend"], lambda origin: build_pair.check_revision(origin, "frontend", FRONTEND)),
            ("POST", "/mcp", build_pair.check_mcp_disabled),
        ):
            with self.subTest(path=path):
                redirected = routes | {(method, path): Reply(b"", 302, location="/local-redirect-trap")}
                with serve(redirected) as (origin, received):
                    with self.assertRaisesRegex(ValueError, "expected a direct HTTP"):
                        callback(origin)
                    self.assertEqual(received, [(method, path, None)])


if __name__ == "__main__":
    unittest.main()
