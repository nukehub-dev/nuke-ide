# *****************************************************************************
# Copyright (C) 2026 NukeHub and others.
#
# Redistribution and use in source and binary forms, with or without
# modification, are permitted provided that the following conditions are met:
#
# 1. Redistributions of source code must retain the above copyright notice,
#    this list of conditions and the following disclaimer.
#
# 2. Redistributions in binary form must reproduce the above copyright notice,
#    this list of conditions and the following disclaimer in the documentation
#    and/or other materials provided with the distribution.
#
# THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
# AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
# IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
# ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE
# LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
# CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
# SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
# INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
# CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
# ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
# POSSIBILITY OF SUCH DAMAGE.
# SPDX-License-Identifier: BSD-2-Clause
# *****************************************************************************

"""Tests for the controlled pytest JSONL reporting plugin."""

from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path

PYTHON_DIR = Path(__file__).resolve().parents[2] / "python"
PLUGIN_PATH = PYTHON_DIR / "nuke_pytest_events.py"


def load_plugin_module():
    spec = importlib.util.spec_from_file_location("nuke_pytest_events_test_mod", PLUGIN_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def run_pytest(project: Path, event_file: Path, *args: str) -> subprocess.CompletedProcess[str]:
    env = dict(os.environ)
    existing = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = str(PYTHON_DIR) + (os.pathsep + existing if existing else "")
    env["NUKE_PYTEST_EVENT_FILE"] = str(event_file)
    return subprocess.run(
        [sys.executable, "-m", "pytest", "-p", "nuke_pytest_events", *args],
        cwd=str(project),
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
    )


def read_events(event_file: Path) -> list[dict]:
    events = []
    for line in event_file.read_text(encoding="utf-8").splitlines():
        if line.strip():
            events.append(json.loads(line))
    return events


def test_discovery_and_outcomes(tmp_path: Path) -> None:
    project = tmp_path / "project"
    project.mkdir()
    (project / "test_sample.py").write_text(
        """import pytest


def test_pass():
    assert 1 + 1 == 2


def test_fail():
    assert False, "expected failure detail"


@pytest.mark.skip(reason="skip reason")
def test_skip():
    pass


@pytest.mark.xfail(reason="xfail reason")
def test_xfail():
    assert False


@pytest.mark.xfail(reason="xpass reason")
def test_xpass():
    assert True


@pytest.fixture
def broken_fixture():
    raise RuntimeError("fixture boom")


def test_setup_error(broken_fixture):
    pass


@pytest.mark.parametrize("value", [1, 2])
def test_param(value):
    assert value > 0
""",
        encoding="utf-8",
    )
    event_file = tmp_path / "events.jsonl"
    result = run_pytest(project, event_file, "test_sample.py")
    assert result.returncode == 1

    events = read_events(event_file)
    collected = {event["nodeId"]: event for event in events if event["type"] == "collected"}
    assert "test_sample.py::test_pass" in collected
    assert "test_sample.py::test_param[1]" in collected
    assert "test_sample.py::test_param[2]" in collected
    sample_collected = collected["test_sample.py::test_pass"]
    assert sample_collected["name"] == "test_pass"
    assert sample_collected["file"].endswith("test_sample.py")
    assert isinstance(sample_collected["line"], int) and sample_collected["line"] >= 1

    started = [event for event in events if event["type"] == "started"]
    assert any(event["nodeId"] == "test_sample.py::test_pass" for event in started)
    assert any(event["nodeId"] == "test_sample.py::test_param[1]" for event in started)

    by_node = {}
    for event in events:
        if event["type"] in {"passed", "failed", "skipped", "xfailed", "xpassed", "error"}:
            by_node.setdefault(event["nodeId"], []).append(event)

    assert by_node["test_sample.py::test_pass"][0]["outcome"] == "passed"
    assert isinstance(by_node["test_sample.py::test_pass"][0]["duration"], (int, float))

    failed = by_node["test_sample.py::test_fail"][0]
    assert failed["type"] == "failed"
    assert failed["outcome"] == "failed"
    assert "expected failure detail" in failed["message"]
    assert isinstance(failed["line"], int)

    skipped = by_node["test_sample.py::test_skip"][0]
    assert skipped["outcome"] == "skipped"
    assert "skip reason" in skipped["message"]

    xfailed = by_node["test_sample.py::test_xfail"][0]
    assert xfailed["type"] == "xfailed"
    assert xfailed["outcome"] == "xfailed"

    xpassed = by_node["test_sample.py::test_xpass"][0]
    assert xpassed["type"] == "xpassed"
    assert xpassed["outcome"] == "xpassed"

    setup_error = by_node["test_sample.py::test_setup_error"][0]
    assert setup_error["type"] == "error"
    assert "fixture boom" in setup_error["message"]

    assert by_node["test_sample.py::test_param[1]"][0]["outcome"] == "passed"
    assert by_node["test_sample.py::test_param[2]"][0]["outcome"] == "passed"

    session = [event for event in events if event["type"] == "sessionFinished"]
    assert session == [{"type": "sessionFinished", "exitCode": 1}]
    assert "1 failed" in result.stdout


def test_collection_error_and_empty_collection(tmp_path: Path) -> None:
    project = tmp_path / "project"
    project.mkdir()
    (project / "test_broken_import.py").write_text(
        "import definitely_missing_module_xyz_abc\n", encoding="utf-8"
    )
    event_file = tmp_path / "errors.jsonl"
    result = run_pytest(project, event_file, "test_broken_import.py")
    assert result.returncode == 2
    events = read_events(event_file)
    errors = [event for event in events if event["type"] == "error"]
    assert errors
    assert any("test_broken_import" in event.get("nodeId", "") for event in errors)
    assert any("definitely_missing_module_xyz_abc" in event.get("message", "") for event in errors)
    assert all(len(event.get("message", "")) <= 4096 for event in errors)

    empty_project = tmp_path / "empty"
    empty_project.mkdir()
    empty_event_file = tmp_path / "empty.jsonl"
    empty_result = run_pytest(empty_project, empty_event_file)
    assert empty_result.returncode == 5
    empty_events = read_events(empty_event_file)
    assert [event for event in empty_events if event["type"] == "collected"] == []
    assert any(event["type"] == "sessionFinished" for event in empty_events)


def test_messages_are_bounded(tmp_path: Path) -> None:
    project = tmp_path / "project"
    project.mkdir()
    long_value = "x" * 6000
    (project / "test_long.py").write_text(
        f"def test_long():\n    assert False, {long_value!r}\n", encoding="utf-8"
    )
    event_file = tmp_path / "long.jsonl"
    result = run_pytest(project, event_file, "test_long.py")
    assert result.returncode == 1
    events = read_events(event_file)
    failed = [event for event in events if event["type"] == "failed"][0]
    assert len(failed["message"]) <= 4096
    assert failed["message"].endswith("[truncated]")


def test_event_cap_adds_truncated_notice(tmp_path: Path) -> None:
    module = load_plugin_module()
    event_file = tmp_path / "cap.jsonl"
    writer = module.EventWriter(str(event_file), max_events=10)
    for index in range(25):
        writer.write({"type": "passed", "nodeId": f"test_{index}"})
    writer.close()
    events = read_events(event_file)
    assert len(events) == 11
    assert events[-1]["type"] == "truncated"
    assert "limit" in events[-1]["message"].lower()
    assert [event["nodeId"] for event in events[:10]] == [f"test_{index}" for index in range(10)]
    assert events[0] == {"type": "passed", "nodeId": "test_0"}
    assert len(module.bounded_text("y" * 9000)) <= 4096


def test_invalid_event_file_path_does_not_break_pytest(tmp_path: Path) -> None:
    project = tmp_path / "project"
    project.mkdir()
    (project / "test_ok.py").write_text("def test_ok():\n    assert True\n", encoding="utf-8")
    env = dict(os.environ)
    existing = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = str(PYTHON_DIR) + (os.pathsep + existing if existing else "")
    env["NUKE_PYTEST_EVENT_FILE"] = str(tmp_path / "missing" / "unwritable" / "events.jsonl")
    result = subprocess.run(
        [sys.executable, "-m", "pytest", "-p", "nuke_pytest_events", "test_ok.py"],
        cwd=str(project),
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert result.returncode == 0
    assert "1 passed" in result.stdout
