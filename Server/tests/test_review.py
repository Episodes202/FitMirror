"""Checks for data handling, measurement independence and resource lifetimes."""

import importlib.util
from pathlib import Path
import sqlite3

import pytest
from pydantic import ValidationError
from fitmirror.storage import Repository
from fitmirror.cloud.storage import CloudRepository
from fitmirror.cloud.schemas import Snapshot


@pytest.mark.parametrize("repo_class", [Repository, CloudRepository])
def test_transaction_closed_even_on_exception(tmp_path, repo_class):
    repo = repo_class(tmp_path)
    with repo.connect() as con:
        con.execute("CREATE TABLE probe (n INTEGER)")
    with pytest.raises(sqlite3.ProgrammingError):
        con.execute("SELECT 1")
    with pytest.raises(ValueError):
        with repo.connect() as con:
            con.execute("INSERT INTO probe VALUES (1)")
            raise ValueError("Abort transaction")
    with pytest.raises(sqlite3.ProgrammingError):
        con.execute("SELECT 1")
    with repo.connect() as con:
        assert con.execute("SELECT count(*) FROM probe").fetchone()[0] == 0


def test_snapshot_rejects_local_collection_details():
    row = dict(
        id="session-demo-123",
        exercise="squat",
        view="side",
        status="interrupted",
        source="camera",
        synthetic=False,
        purpose="training",
        created_at=1,
    )
    assert Snapshot(sessions=[row]).sessions[0].id == row["id"]
    with pytest.raises(ValidationError, match="采集文件"):
        Snapshot(sessions=[dict(row, capture={"subject": "synthetic", "file": "local.jsonl"})])


def test_collection_matrix_does_not_use_target_as_tiebreaker():
    path = (
        Path(__file__).resolve().parents[2]
        / "tools"
        / "threshold-calibration"
        / "evaluate_captures.py"
    )
    spec = importlib.util.spec_from_file_location("calibration_diagnostics", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    events = ["squat_depth", "squat_trunk_lean"]
    assert mod.predicted(events, "squat") == mod.predicted(events[::-1], "squat") == "multiple"
    assert mod.predicted(["squat_depth"], "squat") == "squat_depth"
    assert mod.predicted([], "squat") == "standard"
