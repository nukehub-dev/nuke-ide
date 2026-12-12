#!/usr/bin/env python3
# *****************************************************************************
# Copyright (C) 2024 NukeHub and others.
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
"""Bounded NDJSON streaming tests for the openfoam-studio bridge."""

from __future__ import annotations

import io
import json
import subprocess
import sys
from pathlib import Path

import pytest

_SERVICE_DIR = Path(__file__).parent.parent.parent / "python"
sys.path.insert(0, str(_SERVICE_DIR))

import ffn_service  # noqa: E402
import ffn_stream  # noqa: E402


def _events(text: str) -> list[dict]:
    return [json.loads(line) for line in text.splitlines() if line.strip()]


def test_emitter_bounds_log_lines_and_flushes() -> None:
    """A huge log line is truncated to the wire limit."""
    stream = io.StringIO()
    emitter = ffn_stream.JsonLineEmitter(stream)
    emitter.emit({"type": "log", "line": "x" * 5000})
    emitter.emit({"type": "progress", "time": 1.5, "keff": 1.001})
    lines = _events(stream.getvalue())
    assert lines[0]["type"] == "log"
    assert len(lines[0]["line"]) <= ffn_stream.MAX_LOG_LINE_CHARS
    assert lines[1] == {"type": "progress", "time": 1.5, "keff": 1.001}


def test_emitter_drops_non_finite_values() -> None:
    """NaN and infinity never reach the wire."""
    stream = io.StringIO()
    ffn_stream.JsonLineEmitter(stream)(
        {"type": "progress", "time": float("nan"), "keff": float("inf"), "power": 1e9}
    )
    event = _events(stream.getvalue())[0]
    assert "time" not in event
    assert "keff" not in event
    assert event["power"] == pytest.approx(1e9)


def test_parse_solver_log_line() -> None:
    """Time, step, k-eff, power, and residual lines map to progress."""
    assert ffn_stream.parse_solver_log_line("Time = 12.5") == {
        "type": "progress",
        "time": 12.5,
    }
    assert ffn_stream.parse_solver_log_line("deltaT = 1e-3") == {
        "type": "progress",
        "dt": 1e-3,
    }
    assert ffn_stream.parse_solver_log_line("keff = 1.0021") == {
        "type": "progress",
        "keff": 1.0021,
    }
    assert ffn_stream.parse_solver_log_line("power = 1.5e9") == {
        "type": "progress",
        "power": 1.5e9,
    }
    assert ffn_stream.parse_solver_log_line("Solving for flux0, Initial residual = 1e-05") == {
        "type": "progress",
        "residual": {"label": "flux0", "value": 1e-5},
    }
    assert ffn_stream.parse_solver_log_line("not a metric") is None
    assert ffn_stream.parse_solver_log_line("keff = 1e") is None


def test_solver_log_follower_reads_appended_lines(tmp_path: Path) -> None:
    """The follower tracks growth, parses progress, and bounds raw log lines."""
    log_file = tmp_path / "log.GeN-Foam"
    log_file.write_text("", encoding="utf-8")
    follower = ffn_stream.SolverLogFollower(log_file, max_log_lines=2)
    assert follower.poll() == []

    with log_file.open("a", encoding="utf-8") as handle:
        handle.write("starting solver\n")
        handle.write("Time = 1\n")
        handle.write("keff = 0.999\n")
        handle.write("plain line one\n")
        handle.write("plain line two\n")
        handle.write("plain line three\n")
        handle.flush()
        events = follower.poll()

    types = [event["type"] for event in events]
    assert types.count("progress") == 2
    assert types.count("log") == 3  # two kept lines plus the omission marker
    assert any(event.get("line", "").startswith("... 2 log line") for event in events)
    assert follower.poll() == []

    log_file.write_text("reset\nTime = 2\n", encoding="utf-8")
    reset_events = follower.poll()
    assert reset_events[0] == {"type": "log", "line": "reset"}
    assert reset_events[1] == {"type": "progress", "time": 2.0}


def test_run_case_stream_emits_start_and_error(tmp_path: Path) -> None:
    """A missing project produces NDJSON start/error events and no crash."""
    stream = io.StringIO()
    result = ffn_service.run_case_stream({}, stream=stream)
    assert result["success"] is False
    events = _events(stream.getvalue())
    assert events[0] == {"type": "start", "phase": "queued"}
    assert events[-1]["type"] == "error"
    assert "openfoam.missing-project" in [
        finding["code"] for finding in events[-1]["result"]["findings"]
    ]


def test_stream_cli_writes_only_ndjson(tmp_path: Path) -> None:
    """`--stream` keeps solver chatter off stdout and emits JSON lines only."""
    request_path = tmp_path / "request.json"
    request_path.write_text(json.dumps({"operation": "runCaseStream"}), encoding="utf-8")
    completed = subprocess.run(
        [
            sys.executable,
            str(_SERVICE_DIR / "ffn_service.py"),
            "--request",
            str(request_path),
            "--stream",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert completed.returncode == 1
    stdout_lines = [line for line in completed.stdout.splitlines() if line.strip()]
    assert stdout_lines
    events = [json.loads(line) for line in stdout_lines]
    assert events[0]["type"] == "start"
    assert events[-1]["type"] == "error"
    assert all(event["type"] in ffn_stream.EVENT_TYPES for event in events)
