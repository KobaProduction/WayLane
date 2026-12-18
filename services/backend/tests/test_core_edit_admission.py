import pytest

from app.core_mutation.application import CoreEditAdmission
from app.core_mutation.domain import CoreEditConflict, CoreEditDraft, CorePresetProjectionRejected


class Constraints:
    def __init__(self):
        self.events = []
        self.node_conflict = False
        self.preset_attached = False
        self.invalid_projection = False
        self.inbound_conflict = False

    async def ensure_unassigned(self, core_id):
        self.events.append(("node", core_id))
        if self.node_conflict:
            raise CoreEditConflict("assigned")

    async def has_managed_presets(self, core_id):
        self.events.append(("preset", core_id))
        return self.preset_attached

    async def project_managed_xray_fields(self, core_id, config):
        self.events.append(("projection", core_id, config))
        if self.invalid_projection:
            raise CorePresetProjectionRejected("missing target")
        return {"protected": True}

    async def ensure_managed_inbounds(self, core_id, config, *, requires_xray_shape):
        self.events.append(("inbounds", core_id, config, requires_xray_shape))
        if self.inbound_conflict:
            raise CoreEditConflict("managed inbound")


@pytest.mark.asyncio
async def test_node_conflict_takes_precedence_over_the_preset_lookup():
    constraints = Constraints()
    constraints.node_conflict = constraints.preset_attached = True
    with pytest.raises(CoreEditConflict, match="assigned"):
        await CoreEditAdmission(constraints).prepare(CoreEditDraft(7, "xray", "wg", {}))
    assert constraints.events == [("node", 7)]


@pytest.mark.asyncio
async def test_preset_rejects_conversion_before_projection_or_admission():
    constraints = Constraints()
    constraints.preset_attached = True
    with pytest.raises(CoreEditConflict, match="backend type while managed Xray presets are attached"):
        await CoreEditAdmission(constraints).prepare(CoreEditDraft(7, "xray", "wg", {}))
    assert constraints.events == [("node", 7), ("preset", 7)]


@pytest.mark.asyncio
async def test_unbound_type_change_still_checks_managed_inbounds_without_projection():
    constraints = Constraints()
    config = {"wg": True}
    prepared = await CoreEditAdmission(constraints).prepare(CoreEditDraft(7, "xray", "wg", config))
    assert prepared.engine == "wg"
    assert prepared.document is config
    assert constraints.events == [("node", 7), ("preset", 7), ("inbounds", 7, config, True)]


@pytest.mark.asyncio
@pytest.mark.parametrize(("current", "requested"), [("xray", None), ("xray", "xray"), (None, None)])
async def test_implicit_and_same_xray_type_validate_projected_fields(current, requested):
    constraints = Constraints()
    config = {"manual": True}
    prepared = await CoreEditAdmission(constraints).prepare(CoreEditDraft(7, current or "xray", requested, config))
    assert prepared.engine == "xray"
    assert prepared.document == {"protected": True}
    assert constraints.events == [("projection", 7, config), ("inbounds", 7, prepared.document, True)]
    assert config == {"manual": True}


@pytest.mark.asyncio
async def test_invalid_projection_stops_before_managed_admission():
    constraints = Constraints()
    constraints.invalid_projection = True
    with pytest.raises(CorePresetProjectionRejected, match="missing target"):
        await CoreEditAdmission(constraints).prepare(CoreEditDraft(7, "xray", "xray", {}))
    assert constraints.events == [("projection", 7, {})]


@pytest.mark.asyncio
async def test_same_non_xray_type_still_checks_managed_inbounds():
    constraints = Constraints()
    constraints.inbound_conflict = True
    with pytest.raises(CoreEditConflict, match="managed inbound"):
        await CoreEditAdmission(constraints).prepare(CoreEditDraft(7, "wg", "wg", {}))
    assert constraints.events == [("inbounds", 7, {}, False)]
