"""Offline and synthetic coverage of release information and rollback gating."""
import pytest
from alembic.script import ScriptDirectory
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routers import home
from scripts.check_rollback_schema import MIGRATIONS, require_same_schema


@pytest.mark.parametrize(
    ("data", "expected"),
    [(None, None), (b"example-token=private", None), (b"a" * 40 + bytes([10]), "a" * 40), (b"a" * 41, None)],
)
def test_build_info_reports_only_a_baked_full_sha(tmp_path, monkeypatch, data, expected):
    marker = tmp_path / "revision"
    monkeypatch.setattr(home, "BUILD_REVISION_FILE", marker)
    if data is not None:
        marker.write_bytes(data)
    app = FastAPI()
    app.include_router(home.router)
    response = TestClient(app).get("/api/build-info")
    assert response.status_code == 200
    assert response.json() == {"component": "backend", "revision": expected}
    assert response.headers["Cache-Control"] == "no-store"


def test_boot_schema_guard_denies_drift_in_both_directions():
    head = ScriptDirectory(str(MIGRATIONS)).get_current_head()
    assert require_same_schema(head) == head
    with pytest.raises(ValueError, match="app-only rollback blocked"):
        require_same_schema("e4ab9fc21d76")
    with pytest.raises(ValueError, match="app-only rollback blocked"):
        require_same_schema("fffffffffffa")
