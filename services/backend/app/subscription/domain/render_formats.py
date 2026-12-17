"""Metadata for actual public subscription rendering targets."""

from dataclasses import dataclass


@dataclass(frozen=True)
class RenderFormat:
    driver: str
    media_type: str
    extension: str
    as_base64: bool = False
    headers_in_body: bool = False


_FORMATS = {
    "clash_meta": RenderFormat("clash_meta", "text/yaml", ".yaml", headers_in_body=True),
    "clash": RenderFormat("clash", "text/yaml", ".yaml", headers_in_body=True),
    "sing_box": RenderFormat("sing_box", "application/json", ".json"),
    "links_base64": RenderFormat("links", "text/plain", ".txt", as_base64=True, headers_in_body=True),
    "links": RenderFormat("links", "text/plain", ".txt", headers_in_body=True),
    "outline": RenderFormat("outline", "application/json", ".json"),
    "wireguard": RenderFormat("wireguard", "application/zip", ".zip"),
    "xray": RenderFormat("xray", "application/json", ".json"),
}


def render_format(target: str | None) -> RenderFormat | None:
    return _FORMATS.get(target) if target is not None else None


def render_extension(target: str | None) -> str:
    spec = render_format(target)
    return spec.extension if spec is not None else ""


def render_is_base64(target: str | None) -> bool:
    spec = render_format(target)
    return spec is not None and spec.as_base64
