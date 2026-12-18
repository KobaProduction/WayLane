"""Check explicitly expected image revisions through the existing HTTPS ingress."""
import argparse
import json
import re
from urllib.request import Request, urlopen

PATHS = {"backend": "/api/build-info", "frontend": "/waylane-build-info.json"}


def parse_revision(text: str) -> str:
    if not re.fullmatch(r"[0-9a-f]{40}", text):
        raise argparse.ArgumentTypeError("specify a full 40-character lowercase Git revision")
    return text


def check_revision(origin: str, component: str, expected: str) -> None:
    request = Request(origin + PATHS[component], headers={"Cache-Control": "no-cache"})
    with urlopen(request, timeout=10) as response:
        if response.geturl() != request.full_url or response.headers.get_content_type() != "application/json":
            raise ValueError(f"{component}: expected a direct JSON build-info response")
        if "no-store" not in response.headers.get("Cache-Control", "").lower():
            raise ValueError(f"{component}: build-info can be cached")
        payload = json.loads(response.read(1024))
    if payload != {"component": component, "revision": expected}:
        raise ValueError(f"{component}: build identity does not match expected {expected}")
    print(f"{component}: {expected}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin", help="e.g. https://dev.waylane.koba.nexus")
    for component in PATHS:
        parser.add_argument(f"--{component}", type=parse_revision, required=True)
    args = parser.parse_args()
    if not re.fullmatch(r"(?:https://[^/?#@\s]+|http://127\.0\.0\.1:[0-9]+)/*", args.origin):
        parser.error("use an HTTPS origin without credentials or a loopback test port")
    try:
        for component in PATHS:
            check_revision(args.origin.rstrip("/"), component, getattr(args, component))
    except (OSError, ValueError) as error:
        parser.exit(1, f"Build pair not verified: {error}\n")


if __name__ == "__main__":
    main()
