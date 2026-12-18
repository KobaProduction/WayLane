"""Private composition over protected editor validation; returns only typed metadata."""

from sqlalchemy.ext.asyncio import AsyncSession

from app.blazecore_apply.adapters import BackendProfiles
from app.core_configs_catalog.adapters import repository
from app.core_editor_draft import application as drafts
from app.core_editor_draft.adapters import preview_reload_grace
from app.core_editor_draft.domain import Draft

from ..domain.changes import (
    AssignmentChange,
    AssignmentFacts,
    AssignmentProfile,
    GraceChange,
    GraceValue,
    StageConflict,
)
from ..ports.changes import OfflineAssignmentCandidate


def _grace(setting: drafts.ReloadGraceSetting) -> GraceValue:
    if setting.mode == "unsupported" or setting.seconds is None:
        raise StageConflict("Current editor setting is not supported")
    return GraceValue(setting.mode, setting.seconds)


def _profile(row: dict | None) -> AssignmentProfile | None:
    if row is None:
        return None
    return AssignmentProfile(row["status"], row["revision"], row["applied_revision"],
                             row["source_config_id"], row["source_config_revision"])


class _SqlOfflineCandidate:
    def __init__(self, reader: BackendProfiles, source: dict | None, target: dict | None, profile: dict | None):
        self._reader, self._source, self._profile = reader, source, profile
        self._facts = AssignmentFacts(source["revision"] if source else None, target["generation"] if target else None,
                                      target["profile_revision"] if target else None, _profile(profile))

    @property
    def facts(self) -> AssignmentFacts:
        return self._facts

    def is_modern_document(self) -> bool:
        return self._source is not None and self._reader.is_modern(self._source)

    async def validate(self, expected_profile_revision: int) -> None:
        if self._source is None:
            raise StageConflict("Saved configuration changed or is unavailable")
        entries = await self._reader.entries(self._source)
        await self._reader.candidate(self._profile, entries, expected_profile_revision)


def grace_draft(request: GraceChange) -> Draft:
    return drafts.reload_grace_draft(str(request.config_id), request.expected_revision, request.seconds)


class SqlChangePreview:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def grace(self, request: GraceChange) -> tuple[GraceValue, GraceValue]:
        before, after = await preview_reload_grace(self.db, str(request.config_id),
                                                  request.expected_revision, request.seconds)
        return _grace(before), _grace(after)

    async def assignment_candidate(self, request: AssignmentChange) -> OfflineAssignmentCandidate:
        reader = BackendProfiles(self.db)
        source = await reader.source(str(request.config_id))
        target = await repository.assignment_target(self.db, str(request.node_uuid))
        profile = await reader.active(str(request.node_uuid))
        return _SqlOfflineCandidate(reader, source, target, profile)
