"""Materialize only when opted in, and never authenticate or persist transport state."""

from .domain import prepare_projection, project
from .ports import AdmissionSource


async def materialize(
    source: AdmissionSource, node: str, config: dict, *, managed_tags: list[str] | None = None,
) -> dict:
    tags = await source.tags(node) if managed_tags is None else managed_tags
    if not tags:
        source.observe(node, 0, 0, 0)
        return config
    prepared = prepare_projection(config, tags)
    result = project(prepared, await source.eligible(tags))
    source.observe(node, result.managed_inbounds, result.client_bindings, result.candidate_bindings)
    return result.config
