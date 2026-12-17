"""Drive rendering with the same format metadata used by public HTTP surfaces."""

from typing import Literal, Protocol

from app.subscription.domain.render_formats import render_format


class Renderer[Account](Protocol):
    async def randomize(self) -> bool: ...
    async def render(
        self, user: Account, *, format_name: str, as_base64: bool | Literal[""], randomize: bool,
    ) -> str | bytes: ...


async def render_config[Account](port: Renderer[Account], user: Account, target: str) -> tuple[str | bytes, str]:
    spec = render_format(target)
    randomize = await port.randomize()
    result = await port.render(
        user, format_name=spec.driver if spec else "", as_base64=spec.as_base64 if spec else "", randomize=randomize,
    )
    if spec is None:
        # Keep the existing failed-metadata contract if a substituted renderer permits unknown formats.
        raise KeyError("media_type")
    return result, spec.media_type
