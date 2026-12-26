#!/usr/bin/env python3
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

"""Controlled pytest reporting plugin for Nuke Python.

Loaded with ``python -m pytest -p nuke_pytest_events``. When
``NUKE_PYTEST_EVENT_FILE`` is set, bounded JSONL event records are written to
that private file and flushed after every line. The plugin never changes test
collection/execution behavior and never raises into pytest: any reporting
failure simply disables further writes.

Event schema (one JSON object per line):
- ``{"type": "collected", "nodeId", "file", "line", "name"}``
- ``{"type": "started", "nodeId", "line"?}``
- ``{"type": "passed"|"failed"|"skipped"|"xfailed"|"xpassed", "nodeId",
  "outcome", "duration", "message"?, "line"?}``
- ``{"type": "error", "nodeId", "outcome": "error", "message", "duration"?}``
- ``{"type": "sessionFinished", "exitCode"}``
- ``{"type": "truncated", "message"}`` when the event cap is reached.
"""

from __future__ import annotations

import json
import os
from typing import Any

PROTOCOL_VERSION = 1
MAX_EVENTS = 5000
MAX_MESSAGE_CHARS = 4096
MAX_NODE_ID_CHARS = 1024

_writer: EventWriter | None = None
_initialized = False
_started: set[str] = set()


def bounded_text(value: Any, limit: int = MAX_MESSAGE_CHARS) -> str:
    """Return a bounded text representation for an event field."""
    if value is None:
        return ""
    try:
        text = value if isinstance(value, str) else str(value)
    except Exception:
        return ""
    if len(text) <= limit:
        return text
    marker = "\n... [truncated]"
    keep = max(0, limit - len(marker))
    return text[:keep] + marker


class EventWriter:
    """Bounded JSONL event writer with a flush per record."""

    def __init__(
        self,
        path: str,
        max_events: int = MAX_EVENTS,
        max_message_chars: int = MAX_MESSAGE_CHARS,
    ) -> None:
        self._path = path
        self._max_events = max(1, int(max_events))
        self._max_message_chars = max(64, int(max_message_chars))
        self._stream: Any = None
        self._count = 0
        self._truncated = False
        try:
            self._stream = open(path, "a", encoding="utf-8")
        except Exception:
            self._stream = None

    def write(self, event: dict[str, Any]) -> None:
        if self._stream is None or self._truncated:
            return
        try:
            if self._count >= self._max_events:
                self._truncated = True
                self._write_line(
                    {
                        "type": "truncated",
                        "message": f"Event limit of {self._max_events} reached; additional events omitted.",
                    }
                )
                return
            self._write_line(event)
        except Exception:
            self._stream = None

    def _write_line(self, event: dict[str, Any]) -> None:
        if self._stream is None:
            return
        serialized = json.dumps(event, ensure_ascii=False, separators=(",", ":"))
        self._stream.write(serialized + "\n")
        self._stream.flush()
        self._count += 1

    def close(self) -> None:
        stream = self._stream
        self._stream = None
        if stream is not None:
            try:
                stream.flush()
            except Exception:
                pass
            try:
                stream.close()
            except Exception:
                pass


def _get_writer() -> EventWriter | None:
    global _writer, _initialized
    if not _initialized:
        _initialized = True
        path = os.environ.get("NUKE_PYTEST_EVENT_FILE", "").strip()
        if path:
            _writer = EventWriter(path)
    return _writer


def _reset_state() -> None:
    global _writer, _initialized
    if _writer is not None:
        _writer.close()
    _writer = None
    _initialized = False
    _started.clear()


def _item_file(item: Any) -> str:
    try:
        path = getattr(item, "path", None)
        if path is not None:
            return str(path)
        fspath = getattr(item, "fspath", None)
        if fspath is not None:
            return str(fspath)
    except Exception:
        pass
    return ""


def _location_line(location: Any) -> int | None:
    try:
        if isinstance(location, (tuple, list)) and len(location) > 1:
            line = location[1]
            if isinstance(line, int) and line >= 0:
                return line + 1
    except Exception:
        pass
    return None


def _item_line(item: Any) -> int | None:
    try:
        return _location_line(getattr(item, "location", None))
    except Exception:
        return None


def _report_line(report: Any) -> int | None:
    try:
        return _location_line(getattr(report, "location", None))
    except Exception:
        return None


def _report_message(report: Any) -> str:
    try:
        longreprtext = getattr(report, "longreprtext", None)
        if isinstance(longreprtext, str) and longreprtext:
            return bounded_text(longreprtext)
    except Exception:
        pass
    try:
        longrepr = getattr(report, "longrepr", None)
        if longrepr is not None:
            return bounded_text(longrepr)
    except Exception:
        pass
    return ""


def _bounded_nodeid(value: Any) -> str:
    return bounded_text(value if isinstance(value, str) else "", MAX_NODE_ID_CHARS)


def _with_line(event: dict[str, Any], line: int | None) -> dict[str, Any]:
    if line is not None:
        event["line"] = line
    return event


def _report_duration(report: Any) -> float:
    try:
        raw = getattr(report, "duration", 0.0)
        if isinstance(raw, (int, float)):
            return float(raw)
    except Exception:
        pass
    return 0.0


def pytest_configure(config: Any) -> None:
    try:
        _get_writer()
    except Exception:
        pass


def pytest_unconfigure(config: Any) -> None:
    try:
        _reset_state()
    except Exception:
        pass


def pytest_collection_finish(session: Any) -> None:
    writer = _get_writer()
    if writer is None:
        return
    try:
        items = getattr(session, "items", None) or []
    except Exception:
        return
    for item in items:
        try:
            nodeid = getattr(item, "nodeid", None)
            if not isinstance(nodeid, str) or not nodeid:
                continue
            name = getattr(item, "name", None)
            if not isinstance(name, str) or not name:
                name = nodeid.split("::")[-1]
            event: dict[str, Any] = {
                "type": "collected",
                "nodeId": nodeid,
                "file": _item_file(item),
                "name": name,
            }
            _with_line(event, _item_line(item))
            writer.write(event)
        except Exception:
            continue


def pytest_collectreport(report: Any) -> None:
    writer = _get_writer()
    if writer is None:
        return
    try:
        if not getattr(report, "failed", False):
            return
        event = {
            "type": "error",
            "nodeId": _bounded_nodeid(getattr(report, "nodeid", "")),
            "outcome": "error",
            "message": _report_message(report) or "Test collection failed.",
        }
        writer.write(event)
    except Exception:
        pass


def pytest_runtest_logreport(report: Any) -> None:
    writer = _get_writer()
    if writer is None:
        return
    try:
        nodeid = _bounded_nodeid(getattr(report, "nodeid", ""))
        when = getattr(report, "when", "")
        outcome = getattr(report, "outcome", "")
        duration = _report_duration(report)
        line = _report_line(report)
        wasxfail = hasattr(report, "wasxfail")

        if when == "setup":
            if outcome == "passed":
                if nodeid not in _started:
                    _started.add(nodeid)
                    event = {"type": "started", "nodeId": nodeid, "outcome": "started"}
                    _with_line(event, line)
                    writer.write(event)
            elif outcome == "skipped":
                event_type = "xfailed" if wasxfail else "skipped"
                event = {
                    "type": event_type,
                    "nodeId": nodeid,
                    "outcome": event_type,
                    "duration": duration,
                }
                _with_line(event, line)
                message = _report_message(report)
                if message:
                    event["message"] = message
                writer.write(event)
            elif outcome == "failed":
                event = {
                    "type": "error",
                    "nodeId": nodeid,
                    "outcome": "error",
                    "duration": duration,
                    "message": _report_message(report) or "Test setup failed.",
                }
                _with_line(event, line)
                writer.write(event)
        elif when == "call":
            if nodeid and nodeid not in _started:
                _started.add(nodeid)
                event = {"type": "started", "nodeId": nodeid, "outcome": "started"}
                _with_line(event, line)
                writer.write(event)
            if outcome == "passed":
                event_type = "xpassed" if wasxfail else "passed"
            elif outcome == "skipped":
                event_type = "xfailed" if wasxfail else "skipped"
            else:
                event_type = "failed"
            event = {
                "type": event_type,
                "nodeId": nodeid,
                "outcome": event_type,
                "duration": duration,
            }
            _with_line(event, line)
            if outcome != "passed" or wasxfail:
                message = _report_message(report)
                if not message and wasxfail:
                    try:
                        reason = getattr(report, "wasxfail", "")
                        message = bounded_text(reason)
                    except Exception:
                        message = ""
                if message:
                    event["message"] = message
            writer.write(event)
        elif when == "teardown":
            if outcome == "failed":
                event = {
                    "type": "error",
                    "nodeId": nodeid,
                    "outcome": "error",
                    "duration": duration,
                    "message": _report_message(report) or "Test teardown failed.",
                }
                _with_line(event, line)
                writer.write(event)
    except Exception:
        pass


def pytest_sessionfinish(session: Any, exitstatus: Any) -> None:
    writer = _get_writer()
    if writer is None:
        return
    try:
        status = int(exitstatus) if exitstatus is not None else 0
    except Exception:
        status = 0
    try:
        writer.write({"type": "sessionFinished", "exitCode": status})
    except Exception:
        pass
