"""Validate and apply existing Client Template operations and refresh order."""

from .domain import (
    TemplateRejected,
    group_delete_selection,
    require_not_system,
    require_remaining,
    validate_decoded,
    validate_default_edit,
)
from .ports import TemplateCodec, TemplateMutation


def validate_content(codec: TemplateCodec, kind: str, content: str) -> None:
    try:
        validate_decoded(kind, codec.decode(kind, content))
    except Exception as exc:
        raise TemplateRejected(400, f"Invalid template content: {exc!s}") from exc


async def create_template[View](port: TemplateMutation[View], kind: str, content: str) -> View:
    await port.validate(kind, content)
    saved = await port.create()
    port.log(saved, "created")
    await port.synchronize()
    return port.project(saved)


async def update_template[View](
    port: TemplateMutation[View], template_id: int, content: str | None, make_default: bool | None,
) -> View:
    template = await port.find(template_id)
    if content is not None:
        await port.validate(template.kind, content)
    validate_default_edit(template, make_default)
    saved = await port.edit(template)
    port.log(saved, "modified")
    await port.synchronize()
    return port.project(saved)


async def delete_template(port: TemplateMutation, template_id: int) -> None:
    template = await port.find(template_id)
    require_not_system(template, batch=False)
    require_remaining(await port.count_kind(template.kind), 1, kind=None)
    replacement = (
        await port.replacement(template.kind, {template.id}, single=True)
        if template.is_default else None
    )
    cleared = await port.clear_host_refs({template.id})
    await port.remove(template)
    if replacement is not None:
        await port.make_default(replacement)
    port.log(template, "deleted", cleared)
    await port.synchronize()


async def delete_selected(port: TemplateMutation, ids: list[int]) -> list[str]:
    rows = await port.find_selected(ids)
    grouped = group_delete_selection(ids, rows)
    for kind, selected in grouped.items():
        require_remaining(await port.count_kind(kind), len(selected), kind=kind)
    for kind, selected in grouped.items():
        if any(row.is_default for row in selected):
            replacement = await port.replacement(kind, {row.id for row in selected}, single=False)
            if replacement:
                await port.make_default(replacement)
    selected_ids = [row.id for row in rows]
    cleared = await port.clear_host_refs(selected_ids)
    await port.remove_many(selected_ids)
    await port.synchronize()
    for row in rows:
        port.log(row, "deleted")
    if cleared:
        port.log_cleared(cleared)
    return [row.name for row in rows]
