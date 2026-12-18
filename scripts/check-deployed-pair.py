"""Check expected build identities and, optionally, disabled MCP on loopback."""
import argparse
import json
import re
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

PATHS = {"backend": "/api/build-info", "frontend": "/waylane-build-info.json"}
MCP_PATHS = (("/mcp", "POST"), ("/.well-known/oauth-protected-resource/mcp", "GET"))
BODY_LIMIT = 1024


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def parse_revision(text: str) -> str:
    if not re.fullmatch(r"[0-9a-f]{40}", text):
        raise argparse.ArgumentTypeError("specify a full 40-character lowercase Git revision")
    return text


def _local_http_origin(origin: str) -> bool:
    match = re.fullmatch(r"http://127\.0\.0\.1:([1-9][0-9]{0,4})", origin)
    return bool(match and int(match.group(1)) <= 65535)


def _open_response(origin, path, method):
    # A fixture cannot accidentally send a request through a proxy inherited
    # from the machine. Non-loopback HTTPS build checks retain proxy support.
    handlers = [_NoRedirect()]
    if urlsplit(origin).hostname == "127.0.0.1":
        handlers.append(ProxyHandler({}))
    request = Request(origin + path, headers={"Cache-Control": "no-cache"}, method=method)
    try:
        return build_opener(*handlers).open(request, timeout=10)
    except HTTPError as response:
        return response


def _no_store(headers):
    return any(
        item.strip().lower() == "no-store"
        for value in headers.get_all("Cache-Control", [])
        for item in value.split(",")
    )


def _read_json(origin, path, method, expected_status):
    with _open_response(origin, path, method) as response:
        if response.geturl() != origin + path or response.getcode() != expected_status:
            raise ValueError(f"{path}: expected a direct HTTP {expected_status} response")
        if response.headers.get_content_type() != "application/json":
            raise ValueError(f"{path}: expected application/json, not an SPA or proxy error page")
        if not _no_store(response.headers):
            raise ValueError(f"{path}: response can be cached")
        body = response.read(BODY_LIMIT + 1)
    if len(body) > BODY_LIMIT:
        raise ValueError(f"{path}: response exceeds {BODY_LIMIT} bytes")
    try:
        return json.loads(body)
    except ValueError as error:
        raise ValueError(f"{path}: invalid JSON response") from error


def check_revision(origin: str, component: str, expected: str) -> None:
    payload = _read_json(origin, PATHS[component], "GET", 200)
    if payload != {"component": component, "revision": expected}:
        raise ValueError(f"{component}: build identity does not match expected {expected}")
    print(f"{component}: {expected}")


def check_mcp_disabled(origin: str) -> None:
    if not _local_http_origin(origin):
        raise ValueError("the MCP-disabled probe requires a literal http://127.0.0.1:<port> origin")
    for path, method in MCP_PATHS:
        # The resource probe is an empty unauthenticated POST, not an MCP call.
        payload = _read_json(origin, path, method, 404)
        if payload != {"detail": "Not Found"}:
            raise ValueError(f"{path}: expected the disabled backend's JSON 404")
        print(f"{method} {path}: direct JSON 404, no-store")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin", help="e.g. https://dev.waylane.koba.nexus")
    for component in PATHS:
        parser.add_argument(f"--{component}", type=parse_revision, required=True)
    parser.add_argument(
        "--mcp-disabled-local", action="store_true", help="also check disabled MCP routes on a literal local HTTP port",
    )
    args = parser.parse_args()
    origin = args.origin.rstrip("/")
    if args.mcp_disabled_local and not _local_http_origin(args.origin):
        parser.error("--mcp-disabled-local requires a literal http://127.0.0.1:<port> origin")
    if not re.fullmatch(r"https://[^/?#@\s]+", origin) and not _local_http_origin(origin):
        parser.error("use an HTTPS origin without credentials or a loopback test port")
    try:
        for component in PATHS:
            check_revision(origin, component, getattr(args, component))
        if args.mcp_disabled_local:
            check_mcp_disabled(origin)
    except (OSError, ValueError) as error:
        parser.exit(1, f"Build pair not verified: {error}\n")


if __name__ == "__main__":
    main()
