"""Preserve the historical PasarGuard upgrade path for existing databases."""

import ast
import hashlib
import json
import re
import subprocess
import sys
from itertools import pairwise
from pathlib import Path

from alembic.config import Config
from alembic.script import ScriptDirectory

from app.db import models

MIGRATIONS = Path("app/db/migrations")


def test_original_pasarguard_history_is_intact_and_waylane_extends_it():
    manifest = json.loads((MIGRATIONS / "legacy_history_sha256.json").read_text())
    assert len(manifest) == 160
    for filename, sha in manifest.items():
        content = (MIGRATIONS / "versions" / filename).read_bytes()
        assert hashlib.sha256(content).hexdigest() == sha, filename

    history = ScriptDirectory.from_config(Config("alembic.ini"))
    assert history.get_bases() == ["94a5cc12c0d6"]
    assert len(history.get_heads()) == 1
    assert all(re.fullmatch(r"[0-9a-f]{12}", head) for head in history.get_heads())
    assert history.get_revision("21bec95874f4").down_revision == "c8d2e4f6a1b3"
    assert history.get_revision("bd1c0d80d86f").down_revision == "21bec95874f4"
    assert history.get_revision("985f97eefe3d").down_revision == "bd1c0d80d86f"
    assert history.get_revision("9266245ebd3d").down_revision == "985f97eefe3d"
    revisions = list(history.walk_revisions())
    assert len(revisions) >= 164
    assert all(re.fullmatch(r"[a-f0-9]{12}", rev.revision) for rev in revisions)
    assert all(re.fullmatch(r"[a-f0-9]{12}_.*\.py", Path(rev.path).name) for rev in revisions)
    assert not any(rev.revision.startswith("waylane_") for rev in revisions)
    new_revisions = [
        history.get_revision(revision) for revision in (
            "21bec95874f4", "bd1c0d80d86f", "985f97eefe3d", "9266245ebd3d"
        )
    ]
    assert all(re.fullmatch(r"[a-f0-9]{12}_.+\.py", Path(rev.path).name) for rev in new_revisions)


def test_waylane_compatibility_bridge_must_never_recreate_existing_tables():
    source = (MIGRATIONS / "versions" / "21bec95874f4_align_waylane_json_types.py").read_text()
    tree = ast.parse(source)
    forbidden_calls = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        if (
            isinstance(node.func, ast.Attribute)
            and isinstance(node.func.value, ast.Name)
            and node.func.value.id == "op"
            and node.func.attr not in {"get_bind", "alter_column"}
        ):
            forbidden_calls.append(node.func.attr)
    assert not forbidden_calls, "Bridge must only adjust existing column types"
    assert "bootstrap_seed" not in source
    assert "secrets" not in source
    assert "create_table" not in source
    assert "drop_table" not in source


def test_revision_map_cli_keeps_product_user_unavailable():
    """Frozen revisions remain loadable without exporting User in runtime ORM."""
    assert "User" not in vars(models)
    assert not hasattr(models, "User")

    backend_dir = Path(__file__).resolve().parents[1]
    history = ScriptDirectory.from_config(Config("alembic.ini"))
    current_head = "0b6d733c5ca4"
    recent_history = (
        current_head, "a61d4203e9bc", "f1b3d58c0a62", "e9c81ac77042",
        "abc3251fb97d", "eb08fa52b3c9", "da9e42106c15", "ce8a4b032e21",
    )
    catalog_revision = "af2d81b54ce9"
    links_revision = "ce4da1f29087"
    owner_revision = "ab3c8f19a042"
    tls_preset_revision = "af7b3b820ac1"
    host_revision = "91dfe0b835da"
    archive_revision = "83ed5b0d1cb7"
    node_event_revision = "51c784d01a96"
    shared_config_revision = "3428de0c791a"
    xray_install_revision = "ab41d63e592c"
    blaze_install_revision = "981f751a42ce"
    mcp_revision = "1a6c837b572d"
    tls_revision = "e4ab9fc21d76"
    reconcile_revision = "d67e4cbf903a"
    merge_revision = "b84d1e6ac209"
    assert history.get_heads() == [current_head]
    for child, parent in pairwise(recent_history):
        assert history.get_revision(child).down_revision == parent
    assert history.get_revision(recent_history[-1]).down_revision == catalog_revision
    assert history.get_revision(catalog_revision).down_revision == links_revision
    assert history.get_revision(links_revision).down_revision == owner_revision
    assert history.get_revision(owner_revision).down_revision == tls_preset_revision
    assert history.get_revision(tls_preset_revision).down_revision == host_revision
    assert history.get_revision(host_revision).down_revision == archive_revision
    assert history.get_revision(archive_revision).down_revision == node_event_revision
    assert history.get_revision(node_event_revision).down_revision == shared_config_revision
    assert history.get_revision(shared_config_revision).down_revision == xray_install_revision
    assert history.get_revision(xray_install_revision).down_revision == blaze_install_revision
    assert history.get_revision(blaze_install_revision).down_revision == mcp_revision
    assert history.get_revision(mcp_revision).down_revision == tls_revision
    assert history.get_revision(tls_revision).down_revision == reconcile_revision
    assert history.get_revision(reconcile_revision).down_revision == merge_revision
    assert set(history.get_revision(merge_revision).down_revision) == {
        "ef64a9c175ab", "2ec2b4683d91"
    }, "The editor and unified-access histories must join without rewriting either"
    assert history.get_revision("ef64a9c175ab").down_revision == "c8d762aa9031"
    assert history.get_revision("c8d762aa9031").down_revision == "48f90b2e8a61"
    assert history.get_revision("48f90b2e8a61").down_revision == "5c81ae320d19"
    assert history.get_revision("2ec2b4683d91").down_revision == "f8de4560c712"
    assert history.get_revision("f8de4560c712").down_revision == "247b706649ee"
    assert history.get_revision("247b706649ee").down_revision == "5c81ae320d19"
    assert history.get_revision("5c81ae320d19").down_revision == "71e63d5b9c10"
    assert not {"ee2d64f8b129", "347ab90ef32c"}.intersection(
        revision.revision for revision in history.walk_revisions()
    )
    assert history.get_revision("71e63d5b9c10").down_revision == "8bbf4e3a79c2"
    assert history.get_revision("8bbf4e3a79c2").down_revision == "e42b81d3f0ac"
    assert history.get_revision("e42b81d3f0ac").down_revision == "71c37a8b5ba7"
    assert history.get_revision("71c37a8b5ba7").down_revision == "9c31a7de620b"
    assert history.get_revision("9c31a7de620b").down_revision == "7b2e9c04a613"
    assert history.get_revision("7b2e9c04a613").down_revision == "4f7c92b6d831"
    assert history.get_revision("4f7c92b6d831").down_revision == "d2b7f0a6234e"
    assert history.get_revision("d2b7f0a6234e").down_revision == "c4bd1a9fa212"
    assert history.get_revision("c4bd1a9fa212").down_revision == "b92c56e21a05"
    assert history.get_revision("b92c56e21a05").down_revision == "a17d6c2e51f0"
    assert history.get_revision("a17d6c2e51f0").down_revision == "f31d9a0b4c25"
    assert history.get_revision("f31d9a0b4c25").down_revision == "e91c3d0a7f24"
    assert history.get_revision("e91c3d0a7f24").down_revision == "d52a91e6c0b4"
    assert history.get_revision("d52a91e6c0b4").down_revision == "c41a5e8dbe23"
    assert history.get_revision("c41a5e8dbe23").down_revision == "b31d7a92c060"
    assert history.get_revision("b31d7a92c060").down_revision == "e62b47a9d5c1"
    assert history.get_revision("e62b47a9d5c1").down_revision == "f0556e841d8b"
    assert set(history.get_revision("f0556e841d8b").down_revision) == {
        "d9f2e8714c33", "a7e36d1b4f90"
    }, "The AWG and UUID-only histories must join without rewriting either revision"
    for args in (("heads",), ("history",)):
        result = subprocess.run(
            [sys.executable, "-m", "alembic", *args],
            cwd=backend_dir,
            capture_output=True,
            text=True,
            timeout=45,
            check=False,
        )
        assert result.returncode == 0, result.stdout + result.stderr
        assert current_head in result.stdout
        if args[0] == "history":
            assert merge_revision in result.stdout
            assert "d9f2e8714c33" in result.stdout
            assert "a7e36d1b4f90" in result.stdout

    # Neither command may install a permanent compatibility alias.
    assert "User" not in vars(models)
    assert not hasattr(models, "User")
