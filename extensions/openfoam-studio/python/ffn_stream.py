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
"""Bounded NDJSON run events for the OpenFOAM Studio bridge.

The streaming bridge writes one compact JSON object per line on stdout. Events
are deliberately small: solver log lines are truncated, progress values are
finite numbers, and result artifact lists keep the same cap as the blocking
run. The Node backend applies a second bounded ring when it forwards events to
the browser.
"""

from __future__ import annotations

import json
import math
import re
import sys
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any, TextIO

EVENT_TYPES = ("start", "progress", "log", "done", "error")
MAX_EVENT_LINE_CHARS = 32000
MAX_LOG_LINE_CHARS = 500
MAX_MESSAGE_CHARS = 2000
MAX_RESULT_ARTIFACTS = 100
MAX_RESULT_LOG_CHARS = 4000
MAX_LOG_LINES_PER_POLL = 40
MAX_BYTES_PER_POLL = 64 * 1024

_TIME_PATTERN = re.compile(r"^Time\s*=\s*([-+0-9.eE]+)\s*$")
_COURANT_PATTERN = re.compile(r"\bCourant Number mean:\s*[-+0-9.eE]+\s+max:\s*([-+0-9.eE]+)")
_DT_PATTERN = re.compile(r"\bdeltaT\s*=\s*([-+0-9.eE]+)")
_KEFF_PATTERN = re.compile(r"\bkeff_?\s*=\s*([-+0-9.eE]+)")
_POWER_PATTERN = re.compile(r"(?<![\w.])power\s*=\s*([-+0-9.eE]+)")
_RESIDUAL_PATTERN = re.compile(r"Solving for\s+([^,\n]+),\s*Initial residual\s*=\s*([-+0-9.eE]+)")


def _finite(value: Any) -> float | None:
    """Return a finite float or ``None``."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    return number if math.isfinite(number) else None


def _bounded_text(value: Any, limit: int) -> str | None:
    """Return a truncated string or ``None``."""
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text:
        return None
    return text if len(text) <= limit else text[:limit]


def _float_token(value: str) -> float | None:
    """Parse a log scalar without letting malformed exponents escape."""
    try:
        return _finite(float(value))
    except ValueError:
        return None


def sanitize_event(event: dict[str, Any]) -> dict[str, Any]:
    """Normalize one event into the bounded wire shape."""
    event_type = event.get("type")
    if event_type not in EVENT_TYPES:
        event_type = "log"

    result: dict[str, Any] = {"type": event_type}
    phase = _bounded_text(event.get("phase"), 80)
    if phase is not None:
        result["phase"] = phase
    for key in ("time", "dt", "keff", "power", "maxCourant"):
        number = _finite(event.get(key))
        if number is not None:
            result[key] = number
    residual = event.get("residual")
    if isinstance(residual, dict):
        label = _bounded_text(residual.get("label"), 120)
        value = _finite(residual.get("value"))
        if label is not None and value is not None:
            result["residual"] = {"label": label, "value": value}
    line = _bounded_text(event.get("line"), MAX_LOG_LINE_CHARS)
    if line is not None:
        result["line"] = line
    message = _bounded_text(event.get("message"), MAX_MESSAGE_CHARS)
    if message is not None:
        result["message"] = message
    sequence = event.get("sequence")
    if isinstance(sequence, int) and not isinstance(sequence, bool) and sequence >= 0:
        result["sequence"] = sequence

    payload = event.get("result")
    if isinstance(payload, dict):
        bounded = dict(payload)
        artifacts = bounded.get("artifacts")
        if isinstance(artifacts, list):
            bounded["artifacts"] = artifacts[:MAX_RESULT_ARTIFACTS]
        log_tail = bounded.get("logTail")
        if isinstance(log_tail, str) and len(log_tail) > MAX_RESULT_LOG_CHARS:
            bounded["logTail"] = log_tail[-MAX_RESULT_LOG_CHARS:]
        result["result"] = bounded
    return result


class JsonLineEmitter:
    """Thread-safe NDJSON writer with a bounded line length."""

    def __init__(self, stream: TextIO | None = None):
        self.stream = stream if stream is not None else sys.stdout
        self._lock = threading.Lock()
        self.closed = False

    def emit(self, event: dict[str, Any]) -> None:
        """Write one event and flush it."""
        payload = sanitize_event(event)
        text = json.dumps(payload, separators=(",", ":")) + "\n"
        if len(text) > MAX_EVENT_LINE_CHARS:
            # Preserve valid JSON: shed the large optional result fields before
            # ever considering truncating the line.
            result = payload.get("result")
            if isinstance(result, dict):
                payload["result"] = {
                    key: value
                    for key, value in result.items()
                    if key not in ("artifacts", "logTail")
                }
                text = json.dumps(payload, separators=(",", ":")) + "\n"
            if len(text) > MAX_EVENT_LINE_CHARS:
                payload.pop("result", None)
                text = json.dumps(payload, separators=(",", ":")) + "\n"
        with self._lock:
            if self.closed:
                return
            try:
                self.stream.write(text)
                self.stream.flush()
            except (BrokenPipeError, OSError, ValueError):
                self.closed = True

    def __call__(self, event: dict[str, Any]) -> None:
        """Allow the emitter to be passed as a callable sink."""
        self.emit(event)


def parse_solver_log_line(line: str) -> dict[str, Any] | None:
    """Map one solver log line to a progress event when it carries a value."""
    text = line.strip()
    if not text:
        return None
    match = _TIME_PATTERN.match(text)
    if match:
        value = _float_token(match.group(1))
        return {"type": "progress", "time": value} if value is not None else None
    match = _COURANT_PATTERN.search(text)
    if match:
        value = _float_token(match.group(1))
        return {"type": "progress", "maxCourant": value} if value is not None else None
    match = _DT_PATTERN.search(text)
    if match:
        value = _float_token(match.group(1))
        return {"type": "progress", "dt": value} if value is not None else None
    match = _KEFF_PATTERN.search(text)
    if match:
        value = _float_token(match.group(1))
        return {"type": "progress", "keff": value} if value is not None else None
    match = _POWER_PATTERN.search(text)
    if match:
        value = _float_token(match.group(1))
        return {"type": "progress", "power": value} if value is not None else None
    match = _RESIDUAL_PATTERN.search(text)
    if match:
        value = _float_token(match.group(2))
        if value is None:
            return None
        return {"type": "progress", "residual": {"label": match.group(1).strip(), "value": value}}
    return None


class SolverLogFollower:
    """Incrementally read appended solver log lines."""

    def __init__(self, path: Path, max_log_lines: int = MAX_LOG_LINES_PER_POLL):
        self.path = path
        self.max_log_lines = max(0, max_log_lines)
        self.offset = 0
        self._buffer = ""
        self._log_budget = self.max_log_lines

    def _read_new_text(self) -> str:
        try:
            size = self.path.stat().st_size
        except OSError:
            return ""
        if size < self.offset:
            self.offset = 0
            self._buffer = ""
        if size == self.offset:
            return ""
        try:
            with self.path.open("rb") as handle:
                handle.seek(self.offset)
                chunk = handle.read(MAX_BYTES_PER_POLL)
        except OSError:
            return ""
        self.offset += len(chunk)
        return chunk.decode("utf-8", errors="ignore")

    def poll(self) -> list[dict[str, Any]]:
        """Return the parsed events for lines appended since the last poll."""
        self._log_budget = self.max_log_lines
        self._buffer += self._read_new_text()
        if len(self._buffer) > MAX_BYTES_PER_POLL:
            self._buffer = self._buffer[-MAX_LOG_LINE_CHARS:]
        if not self._buffer:
            return []
        lines = self._buffer.split("\n")
        self._buffer = lines.pop()
        events: list[dict[str, Any]] = []
        omitted = 0
        for line in lines:
            text = line.rstrip("\r")
            if not text.strip():
                continue
            progress = parse_solver_log_line(text)
            if progress is not None:
                events.append(progress)
                continue
            if self._log_budget > 0:
                events.append({"type": "log", "line": text})
                self._log_budget -= 1
            else:
                omitted += 1
        if omitted > 0:
            events.append({"type": "log", "line": f"... {omitted} log line(s) omitted"})
        return events


def follow_log(
    path: Path,
    emit: Callable[[dict[str, Any]], None],
    poll_interval: float = 0.25,
) -> Any:
    """Start a daemon thread that emits log/progress events until stopped."""
    stop = threading.Event()
    follower = SolverLogFollower(path)

    def run() -> None:
        while not stop.is_set():
            for event in follower.poll():
                emit(event)
            stop.wait(poll_interval)
        for event in follower.poll():
            emit(event)

    thread = threading.Thread(target=run, name="ffn-log-follower", daemon=True)
    thread.start()

    def close() -> None:
        stop.set()
        thread.join(timeout=max(1.0, poll_interval * 4))

    return close
