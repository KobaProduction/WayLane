"""Check, compile and queue a native generation without talking to the Node."""

from .domain import Conflict, Edit, InvalidDocument, Replacement, native_summary, next_revision, ready_for_edit
from .ports import NativeEditor


class NativeProfileEdit:
    def __init__(self, editor: NativeEditor, max_revision: int, document_capability: str, native_capability: str):
        self.editor, self.max_revision = editor, max_revision
        self.document_capability, self.native_capability = document_capability, native_capability

    async def run(self, edit: Edit):
        if not await self.editor.lock_running(edit.node, edit.generation):
            raise Conflict("Running managed BlazeCore required")
        capability = self.document_capability if edit.checked else self.native_capability
        if capability not in (await self.editor.capabilities(edit.node) or []):
            raise Conflict("Node must support the requested native BlazeCore editor format")
        current = await self.editor.lock_profile(edit.node)
        revision = next_revision(edit, current, self.max_revision)
        await self.editor.reject_queued(edit.node, edit.generation)
        ready_for_edit(current)

        replace = await self._compile_replacement(edit, revision)
        await self.editor.save(edit, replace, exists=current is not None)
        await self.editor.invalidate_billing(edit.node)
        await self.editor.commit()
        return {"generation": edit.generation, "revision": revision, "status": "pending", "native_summary": replace.summary}

    async def _compile_replacement(self, edit: Edit, revision: int) -> Replacement:
        try:
            if edit.checked and (edit.source_config is None or edit.source_revision is None):
                raise Conflict("Configuration plan is incomplete")
            if not edit.checked and self.editor.has_document():
                raise Conflict("A document profile requires a checked configuration operation")
            compiled = self.editor.compile(edit)
            source_revision = await self.editor.consume(edit, revision - 1) if edit.checked else edit.source_revision
            publications = self.editor.compile_publications(edit)
        except ValueError:
            raise InvalidDocument("Invalid or unavailable native BlazeCore configuration") from None

        summary = native_summary(edit.entries, compiled.listener_names)
        return Replacement(revision, source_revision, summary, compiled.native, publications)
