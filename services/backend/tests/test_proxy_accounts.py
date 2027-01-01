import pytest

from app.blazecore_native_gate.domain.proxy_accounts import proxy_requirements
from app.blazecore_native_gate.domain.validation import validate_entry_shapes
from app.composable_presets.domain import CompositionError
from app.core_configs_catalog.adapters.preset_overlays import assert_preserved_binding_targets
from app.core_configs_catalog.domain import local_proxy_entry, public_local_proxies, update_local_proxy_entry
from app.core_configs_catalog.domain.preset_targets import public_native_preset_targets


def test_account_presets_never_move_to_another_user_with_the_same_password():
    users = accounts()
    users[1]["password"] = users[0]["password"]
    entry = local_proxy_entry("test", "mixed", 21080, None, None, users)
    slots = public_native_preset_targets([entry])[0]["slots"]
    pointers = {slot["pointer"] for slot in slots}
    for index in range(2):
        for field in ("username", "password"):
            assert f"/inbounds/test/protocol/users/{index}/{field}" in pointers
    binding = {"target_pointer": "/inbounds/test/protocol/users/0/password", "insertion_mode": "replace"}
    with pytest.raises(CompositionError):
        assert_preserved_binding_targets([entry], [update(entry, [{"source": 1}, {"source": 0}])], [binding])


def accounts():
    return [{"username": "first", "password": "one"}, {"username": "second", "password": "two"}]


def update(entry, users):
    return update_local_proxy_entry([entry], name="test", username=None, password=None, users=users)[0]


@pytest.mark.parametrize("kind", ["mixed", "socks", "http"])
def test_account_list_requires_runtime_evidence_only_until_collapsed(kind):
    entry = local_proxy_entry("test", kind, 21080, None, None, accounts())
    assert entry["rules"] == [{"conditions": {"any_destination": True}, "action": "block"}]
    validate_entry_shapes([entry], {}, modern=True)
    view = public_local_proxies([entry])[0]
    assert view["account_count"] == 2
    assert "first" not in str(view) and "second" not in str(view)
    assert "password" not in str(view)
    assert proxy_requirements({"document": {"inbounds": {"test": entry}}}) == {"proxy_users": 1}
    with pytest.raises(ValueError):
        proxy_requirements(entry, modern=False)
    edited = update(entry, [{"source": 1, "password": "changed"}, {"source": 0}])
    assert edited["protocol"]["users"] == [{"username": "second", "password": "changed"}, accounts()[0]]
    single = update(edited, [{"source": 1}])
    assert proxy_requirements(single) == {}
    assert single["protocol"]["password"] == "one"
    assert "users" not in single["protocol"]
    assert entry["protocol"]["users"] == accounts()


@pytest.mark.parametrize("changes", [
    [], [{"source": 2}], [{"source": 0}, {"source": 0}], [{"username": "missing"}],
    [{"source": 0}, {"source": 1, "username": "first"}], [{"source": 0, "password": "я" * 128}],
])
def test_invalid_account_edits(changes):
    with pytest.raises(ValueError):
        edited = update(local_proxy_entry("test", "mixed", 21080, None, None, accounts()), changes)
        validate_entry_shapes([edited], {}, modern=True)


@pytest.mark.parametrize("extra", [{"users": accounts()}, {"accounts": accounts()}, {"managed_users": True}])
def test_raw_json_must_not_mix_authentication_formats(extra):
    entry = local_proxy_entry("test", "socks", 21080, "test", "password")
    entry["protocol"].update(extra)
    with pytest.raises(ValueError):
        validate_entry_shapes([entry], {}, modern=True)
