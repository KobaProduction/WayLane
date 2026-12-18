"""Synthetic ingress, not a deployment or production URL."""
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import json
from pathlib import Path
from threading import Thread
import unittest

SPEC = importlib.util.spec_from_file_location("build_pair", Path(__file__).with_name("check-deployed-pair.py"))
build_pair = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(build_pair)
FRONTEND, BACKEND = "1" * 40, "2" * 40


@contextmanager
def serve(payload, content_type="application/json", cache="no-store"):
    class BuildInfo(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Cache-Control", cache)
            self.end_headers()
            self.wfile.write(json.dumps(payload[self.path]).encode("utf-8"))

        def log_message(self, *_):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), BuildInfo) as server:
        worker = Thread(target=server.serve_forever)
        worker.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            worker.join()


class BuildPairTests(unittest.TestCase):
    def test_components_can_legitimately_differ_if_each_is_explicit(self):
        payload = {
            build_pair.PATHS["frontend"]: {"component": "frontend", "revision": FRONTEND},
            build_pair.PATHS["backend"]: {"component": "backend", "revision": BACKEND},
        }
        with serve(payload) as test_origin:
            build_pair.check_revision(test_origin, "frontend", FRONTEND)
            build_pair.check_revision(test_origin, "backend", BACKEND)
            with self.assertRaisesRegex(ValueError, "does not match"):
                build_pair.check_revision(test_origin, "backend", FRONTEND)

    def test_unknown_html_fallback_and_cache_cannot_pass(self):
        path = build_pair.PATHS["frontend"]
        for revision, media_type, cache in (
            (None, "application/json", "no-store"),
            (FRONTEND, "text/html", "no-store"),
            (FRONTEND, "application/json", "public, max-age=60"),
        ):
            with self.subTest(revision=revision, media_type=media_type, cache=cache):
                payload = {path: {"component": "frontend", "revision": revision}}
                with serve(payload, media_type, cache) as test_origin:
                    with self.assertRaises(ValueError):
                        build_pair.check_revision(test_origin, "frontend", FRONTEND)


if __name__ == "__main__":
    unittest.main()
