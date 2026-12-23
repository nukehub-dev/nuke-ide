"""Tests for the local notebook helper.

Pure framing, MIME normalization, output limits, and clear-output semantics
run in the minimal pytest profile. The real-kernel integration test skips
cleanly unless ``jupyter_client`` and ``ipykernel`` are installed in the
interpreter running pytest.
"""

from __future__ import annotations

import base64
import json
import os
import platform
import queue
import struct
import subprocess
import sys
import threading
import time
from collections import deque
from collections.abc import Callable
from pathlib import Path
from typing import Any

import notebook_helper as helper
import pytest

# ---------------------------------------------------------------------------
# Framing
# ---------------------------------------------------------------------------


def test_encode_decode_frame_roundtrip_and_unknown_fields():
    frame = helper.encode_frame(
        {"type": "event", "text": "héllo 🚀 日本", "extra": {"nested": [1, 2]}}
    )
    assert struct.unpack(">I", frame[:4])[0] == len(frame) - 4
    decoded, remaining = helper.decode_frame(frame)
    assert decoded == {"type": "event", "text": "héllo 🚀 日本", "extra": {"nested": [1, 2]}}
    assert remaining == b""


def test_decode_frame_handles_partial_header_payload_and_coalesced_frames():
    first = helper.encode_frame({"type": "first"})
    second = helper.encode_frame({"type": "second", "text": "λ"})
    assert helper.decode_frame(first[:2]) == (None, first[:2])
    assert helper.decode_frame(first[:6]) == (None, first[:6])
    decoded, rest = helper.decode_frame(first + second)
    assert decoded == {"type": "first"}
    decoded2, rest2 = helper.decode_frame(rest)
    assert decoded2 == {"type": "second", "text": "λ"}
    assert rest2 == b""


def test_decode_frame_rejects_oversized_length_malformed_json_and_non_objects():
    oversized = struct.pack(">I", helper.MAX_FRAME_BYTES + 1)
    with pytest.raises(helper.FrameError, match="exceeds maximum"):
        helper.decode_frame(oversized)

    secret = "do-not-echo-this-secret"
    bad_json = struct.pack(">I", len(secret)) + secret.encode()
    with pytest.raises(helper.FrameError) as caught:
        helper.decode_frame(bad_json)
    assert str(caught.value) == "Malformed JSON frame"
    assert secret not in str(caught.value)

    for payload in (b"[]", b'"text"', b"42", b"null", b"true"):
        raw = struct.pack(">I", len(payload)) + payload
        with pytest.raises(helper.FrameError, match="JSON object"):
            helper.decode_frame(raw)


def test_encode_frame_rejects_non_objects():
    with pytest.raises(helper.FrameError):
        helper.encode_frame(["not", "an", "object"])  # type: ignore[arg-type]
    with pytest.raises(helper.FrameError):
        helper.encode_frame(None)  # type: ignore[arg-type]


def test_variable_summary_parser_bounds_malformed_rows_and_protocol_values():
    text = repr(
        [
            "nuke-variables-v1",
            101,
            True,
            [(f"value_{index}", "int" if index % 2 == 0 else "list") for index in range(101)],
        ]
    )
    variables, total, truncated = helper.parse_variable_summary_literal(text)
    assert len(variables) == helper.VARIABLE_INSPECT_MAX_ROWS
    assert total == 101
    assert truncated is True
    assert variables[0] == {"name": "value_0", "type": "int"}
    assert variables[-1] == {"name": "value_99", "type": "list"}

    for bad in (
        "not a literal",
        "['wrong-tag', 1, False, []]",
        "['nuke-variables-v1', -1, False, []]",
        "['nuke-variables-v1', 1, 'no', []]",
        "['nuke-variables-v1', 1, False, [('x', 'unsupported')]]",
        "['nuke-variables-v1', 1, False, [(123, 'int')]]",
        "['nuke-variables-v1', 1, False, [('x', 'int', 'extra')]]",
        "['nuke-variables-v1', 0, False, [('x', 'int')]]",
    ):
        with pytest.raises(helper.InspectVariablesError):
            helper.parse_variable_summary_literal(bad)


def test_variable_summary_parser_skips_unsupported_names_and_reports_truncation():
    long_name = "x" * (helper.VARIABLE_INSPECT_MAX_NAME_LENGTH + 1)
    supplementary_name = "\U00020000" * 41
    assert len(supplementary_name) == 41
    assert len(supplementary_name.encode("utf-16-le")) // 2 == 82
    unicode_literal = repr(["nuke-variables-v1", 1, False, [(supplementary_name, "int")]])
    variables, total, truncated = helper.parse_variable_summary_literal(unicode_literal)
    assert variables == [{"name": supplementary_name, "type": "int"}]
    assert total == 1
    assert truncated is False

    bounded = repr(["nuke-variables-v1", 2, False, [("ok", "float"), ("items", "list")]])
    variables, total, truncated = helper.parse_variable_summary_literal(bounded)
    assert variables == [{"name": "ok", "type": "float"}, {"name": "items", "type": "list"}]
    assert total == 2
    assert truncated is False

    with_long = repr(
        [
            "nuke-variables-v1",
            2,
            False,
            [(long_name, "int"), ("normal", "float")],
        ]
    )
    variables, total, truncated = helper.parse_variable_summary_literal(with_long)
    assert variables == [{"name": "normal", "type": "float"}]
    assert total == 2
    assert truncated is True

    for unsupported in ("", "bad\nname", "bad\x7fname"):
        text = repr(
            [
                "nuke-variables-v1",
                2,
                False,
                [(unsupported, "int"), ("kept", "dict")],
            ]
        )
        variables, total, truncated = helper.parse_variable_summary_literal(text)
        assert variables == [{"name": "kept", "type": "dict"}]
        assert total == 2
        assert truncated is True


def test_variable_summary_parser_enforces_byte_limit_before_literal_eval(monkeypatch):
    valid = repr(["nuke-variables-v1", 1, False, [("alpha", "int")]])
    assert helper.parse_variable_summary_literal(valid) == (
        [{"name": "alpha", "type": "int"}],
        1,
        False,
    )

    literal_eval_called = False

    def fail_literal_eval(_text: str) -> Any:
        nonlocal literal_eval_called
        literal_eval_called = True
        raise AssertionError("ast.literal_eval must not run for oversized summaries")

    monkeypatch.setattr(helper.ast, "literal_eval", fail_literal_eval)
    oversized_secret = "secret-value-do-not-echo"
    oversized = repr(
        [
            "nuke-variables-v1",
            1,
            False,
            [(f"{oversized_secret}-" + "x" * helper.VARIABLE_INSPECT_MAX_RESPONSE_BYTES, "int")],
        ]
    )
    assert len(oversized.encode("utf-8")) > helper.VARIABLE_INSPECT_MAX_RESPONSE_BYTES
    with pytest.raises(helper.InspectVariablesError) as caught:
        helper.parse_variable_summary_literal(oversized)
    error = caught.value
    assert error.code == "outputLimited"
    assert error.message == "Variable summary exceeded the size limit."
    assert error.retryable is True
    assert error.terminal is False
    assert oversized_secret not in error.message
    assert literal_eval_called is False

    multibyte = "é" * (helper.VARIABLE_INSPECT_MAX_RESPONSE_BYTES // 2 + 1)
    assert len(multibyte) <= helper.VARIABLE_INSPECT_MAX_RESPONSE_BYTES
    assert len(multibyte.encode("utf-8")) > helper.VARIABLE_INSPECT_MAX_RESPONSE_BYTES
    with pytest.raises(helper.InspectVariablesError) as multibyte_caught:
        helper.parse_variable_summary_literal(multibyte)
    assert multibyte_caught.value.code == "outputLimited"
    assert multibyte_caught.value.retryable is True
    assert multibyte_caught.value.terminal is False
    assert literal_eval_called is False


def test_variable_inspection_expression_is_a_fixed_compilable_expression():
    compile(helper.VARIABLE_INSPECTION_EXPRESSION, "<variable-inspection>", "eval")
    assert "nuke-variables-v1" in helper.VARIABLE_INSPECTION_EXPRESSION
    assert "eval(" not in helper.VARIABLE_INSPECTION_EXPRESSION
    assert "exec(" not in helper.VARIABLE_INSPECTION_EXPRESSION
    assert "open(" not in helper.VARIABLE_INSPECTION_EXPRESSION
    assert "b.len(name) <= 80" in helper.VARIABLE_INSPECTION_EXPRESSION
    assert "b.ord(c)" in helper.VARIABLE_INSPECTION_EXPRESSION


# ---------------------------------------------------------------------------
# MIME normalization and item limits
# ---------------------------------------------------------------------------


class _ArrayLike:
    def __init__(self, value: Any) -> None:
        self._value = value

    def tolist(self) -> Any:
        return self._value


def test_normalize_mime_value_text_binary_json_and_array_like():
    assert helper.normalize_mime_value("text/plain", "hello") == ("hello", "utf8")
    assert helper.normalize_mime_value("text/plain", ["line1\n", "line2"]) == (
        "line1\nline2",
        "utf8",
    )
    assert helper.normalize_mime_value("text/html", ["<b>", "ok</b>"]) == ("<b>ok</b>", "utf8")
    assert helper.normalize_mime_value("application/json", {"a": 1}) == ('{"a":1}', "utf8")
    assert helper.normalize_mime_value("application/json", ["a", "b"]) == ('["a","b"]', "utf8")
    assert helper.normalize_mime_value("text/plain", _ArrayLike([1, 2])) == ("[1,2]", "utf8")
    assert helper.normalize_mime_value("text/plain", b"bytes") == ("bytes", "utf8")
    assert helper.normalize_mime_value("image/svg+xml", "<svg/>") == ("<svg/>", "utf8")
    png_bytes = b"\x89PNG"
    data, encoding = helper.normalize_mime_value("image/png", png_bytes)
    assert encoding == "base64"
    assert base64.b64decode(data) == png_bytes
    data2, encoding2 = helper.normalize_mime_value("image/jpeg", "  abc=\n  ")
    assert (data2, encoding2) == ("abc=", "base64")


def test_output_item_size_handles_utf8_and_base64_padding():
    assert helper.output_item_size({"data": "é", "encoding": "utf8"}) == 2
    assert (
        helper.output_item_size({"data": base64.b64encode(b"hello").decode(), "encoding": "base64"})
        == 5
    )
    assert helper.output_item_size({"data": "YQ==", "encoding": "base64"}) == 1
    assert helper.output_item_size({"data": "YWI=", "encoding": "base64"}) == 2


def test_build_output_items_skips_oversized_and_invalid_entries():
    big = "x" * 50
    items, truncated = helper.build_output_items(
        {"text/plain": "small", "text/html": big, "application/json": {"value": 1}},
        max_item_bytes=32,
    )
    assert truncated is True
    assert [item["mime"] for item in items] == ["text/plain", "application/json"]
    assert items[0] == {"mime": "text/plain", "data": "small", "encoding": "utf8"}
    assert json.loads(items[1]["data"]) == {"value": 1}


def test_error_item_is_bounded_json_and_metadata_is_cleaned():
    item = helper.build_error_item("ValueError", "boom", ["line1", "line2"])
    assert item["mime"] == helper.ERROR_MIME
    assert item["encoding"] == "utf8"
    payload = json.loads(item["data"])
    assert payload == {"name": "ValueError", "message": "boom", "stack": "line1\nline2"}

    bounded = helper.build_error_item("E", "msg", ["x" * 5000], max_item_bytes=1024)
    assert helper.output_item_size(bounded) <= 1024
    assert "[truncated]" in json.loads(bounded["data"])["stack"]

    assert helper.clean_metadata(None) is None
    assert helper.clean_metadata({"a": _ArrayLike([1, 2])}) == {"a": [1, 2]}
    assert helper.clean_metadata({"huge": "x" * (helper.MAX_METADATA_BYTES + 1)}) is None


# ---------------------------------------------------------------------------
# CellOutputState (translator/output state machine without Jupyter imports)
# ---------------------------------------------------------------------------


def _collector() -> tuple[list[dict[str, Any]], Callable[[dict[str, Any]], None]]:
    events: list[dict[str, Any]] = []

    def emit(event: dict[str, Any]) -> None:
        events.append(event)

    return events, emit


def test_cell_output_state_stream_append_semantics_and_clear_wait():
    events, emit = _collector()
    state = helper.CellOutputState(emit, "run-1", 7)
    state.stream("stdout", "hello ")
    state.maybe_flush_stream("stdout")
    assert events == []
    state.stream("stdout", "world\n")
    state.maybe_flush_stream("stdout")
    assert len(events) == 1
    first = events[0]
    assert first["type"] == "output" and first["append"] is True
    assert first["runId"] == "run-1" and first["cellHandle"] == 7
    assert first["output"]["items"][0]["mime"] == helper.STDOUT_MIME
    assert first["output"]["items"][0]["data"] == "hello world\n"
    output_id = first["output"]["outputId"]

    state.stream("stderr", "warn\n")
    state.maybe_flush_stream("stderr")
    assert events[-1]["output"]["outputId"] != output_id
    assert events[-1]["output"]["items"][0]["mime"] == helper.STDERR_MIME

    state.clear_output(wait=True)
    assert len(events) == 2
    state.stream("stdout", "after\n")
    state.maybe_flush_stream("stdout")
    assert events[2] == {"type": "outputClear", "runId": "run-1", "cellHandle": 7, "wait": False}
    assert events[3]["type"] == "output"
    assert events[3]["output"]["outputId"] != events[0]["output"]["outputId"]

    # pending clear with no new output leaves the previous output visible
    state.clear_output(wait=True)
    count = len(events)
    state.finish()
    assert len(events) == count


def test_cell_output_state_clear_now_discards_buffered_stream():
    events, emit = _collector()
    state = helper.CellOutputState(emit, "run-2", 3)
    state.stream("stdout", "pending")
    state.clear_output(wait=False)
    assert events == [{"type": "outputClear", "runId": "run-2", "cellHandle": 3, "wait": False}]
    state.finish()
    assert len(events) == 1


def test_cell_output_state_rich_and_error_and_display_update():
    events, emit = _collector()
    state = helper.CellOutputState(emit, "run-3", 2)
    output_id = state.new_output_id("display")
    returned = state.rich(
        {"text/plain": "42", "image/png": base64.b64encode(b"png").decode()},
        {"note": "meta"},
        output_id=output_id,
    )
    assert returned == output_id
    rich = events[-1]
    assert rich["type"] == "output" and rich["append"] is False
    assert rich["output"]["outputId"] == output_id
    assert rich["output"]["metadata"] == {"note": "meta"}
    assert [item["mime"] for item in rich["output"]["items"]] == ["text/plain", "image/png"]
    assert rich["output"]["items"][1]["encoding"] == "base64"

    state.update_existing(2, output_id, {"text/plain": "43"})
    update = events[-1]
    assert update == {
        "type": "outputUpdate",
        "runId": "run-3",
        "cellHandle": 2,
        "outputId": output_id,
        "items": [{"mime": "text/plain", "data": "43", "encoding": "utf8"}],
    }

    state.error("ValueError", "boom", ["Traceback", "ValueError: boom"])
    error_event = events[-1]
    assert error_event["type"] == "output"
    item = error_event["output"]["items"][0]
    assert item["mime"] == helper.ERROR_MIME
    assert json.loads(item["data"]) == {
        "name": "ValueError",
        "message": "boom",
        "stack": "Traceback\nValueError: boom",
    }
    assert state.error_emitted is True


def test_cell_output_state_limits_emit_one_truncation_notice():
    events, emit = _collector()
    state = helper.CellOutputState(emit, "run-4", 1, max_cell_bytes=10, max_item_bytes=8)
    state.stream("stdout", "12345\n")
    state.maybe_flush_stream("stdout")
    assert len(events) == 1
    state.stream("stdout", "67890\n")
    state.flush_streams()
    notices = [
        event
        for event in events
        if event["type"] == "output" and event["output"]["outputId"].endswith(":truncated")
    ]
    assert len(notices) == 1
    assert notices[0]["output"]["items"][0]["mime"] == "text/plain"
    assert notices[0]["output"]["items"][0]["data"] == helper.TRUNCATION_TEXT
    assert notices[0]["append"] is False
    # Further output is suppressed, but state stays usable for status handling.
    state.stream("stdout", "more\n")
    state.flush_streams()
    state.rich({"text/plain": "x"})
    notices = [
        event
        for event in events
        if event["type"] == "output" and event["output"]["outputId"].endswith(":truncated")
    ]
    assert len(notices) == 1
    assert state.truncated is True

    # Oversized single rich item also triggers the one-time notice.
    events2, emit2 = _collector()
    state2 = helper.CellOutputState(emit2, "run-5", 1, max_cell_bytes=100, max_item_bytes=8)
    state2.rich({"text/plain": "123456789"})
    notification = [
        event for event in events2 if event["output"]["outputId"].endswith(":truncated")
    ]
    assert len(notification) == 1
    state2.error("E", "msg", [])
    assert state2.error_emitted is True
    assert (
        len([event for event in events2 if event["output"]["outputId"].endswith(":truncated")]) == 1
    )


def test_cell_output_state_enforces_wire_frame_budget(monkeypatch):
    events, emit = _collector()
    monkeypatch.setattr(helper, "MAX_FRAME_BYTES", 300)
    monkeypatch.setattr(helper, "EVENT_FRAME_OVERHEAD", 64)
    state = helper.CellOutputState(
        emit, "run-wire", 1, max_cell_bytes=100_000, max_item_bytes=10_000
    )
    state.rich({"text/plain": "x" * 80, "text/html": "<b>" + "y" * 80 + "</b>"})
    assert state.truncated is True
    assert events[0]["type"] == "output"
    assert [item["mime"] for item in events[0]["output"]["items"]] == ["text/plain"]
    assert events[1]["type"] == "output"
    assert events[1]["output"]["outputId"] == "run-wire:1:truncated"
    assert len(events) == 2


def test_check_runtime_dependencies_reports_missing_modules(monkeypatch):
    def fake_find_spec(name: str) -> Any:
        if name == "jupyter_client":
            return None
        return object()

    monkeypatch.setattr(helper.importlib.util, "find_spec", fake_find_spec)
    message = helper.check_runtime_dependencies()
    assert message is not None
    assert "jupyter_client" in message


# ---------------------------------------------------------------------------
# Real helper integration (skipped cleanly without jupyter_client/ipykernel)
# ---------------------------------------------------------------------------


class _HelperProcess:
    def __init__(self, cwd: Path, runtime_root: Path) -> None:
        self.cwd = cwd
        self.runtime_root = runtime_root
        helper_path = Path(__file__).resolve().parents[2] / "python" / "notebook_helper.py"
        self.process = subprocess.Popen(
            [
                sys.executable,
                "-I",
                str(helper_path),
                "--cwd",
                str(cwd),
                "--runtime-root",
                str(runtime_root),
            ],
            cwd=str(cwd),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=os.environ.copy(),
        )
        self.frames: queue.Queue[dict[str, Any]] = queue.Queue()
        self.stderr_lines: deque[str] = deque(maxlen=20)
        self._reader = threading.Thread(target=self._read_stdout, daemon=True)
        self._err_reader = threading.Thread(target=self._read_stderr, daemon=True)
        self._reader.start()
        self._err_reader.start()

    def _read_stdout(self) -> None:
        buffer = b""
        assert self.process.stdout is not None
        fd = self.process.stdout.fileno()
        while True:
            try:
                chunk = os.read(fd, 65536)
            except OSError:
                break
            if not chunk:
                break
            buffer += chunk
            while True:
                try:
                    frame, buffer = helper.decode_frame(buffer)
                except helper.FrameError as exc:
                    self.frames.put({"type": "__frame_error__", "message": str(exc)})
                    return
                if frame is None:
                    break
                self.frames.put(frame)

    def _read_stderr(self) -> None:
        assert self.process.stderr is not None
        for line in self.process.stderr:
            text = line.decode("utf-8", "replace").strip()
            if text:
                self.stderr_lines.append(text)

    def send(self, frame: dict[str, Any]) -> None:
        assert self.process.stdin is not None
        self.process.stdin.write(helper.encode_frame(frame))
        self.process.stdin.flush()

    def recv(self, timeout: float = 30.0) -> dict[str, Any]:
        try:
            return self.frames.get(timeout=timeout)
        except queue.Empty as exc:
            raise AssertionError(
                f"Timed out waiting for helper frame; stderr={list(self.stderr_lines)}"
            ) from exc

    def collect_until(
        self, predicate: Callable[[dict[str, Any]], bool], timeout: float = 30.0
    ) -> list[dict[str, Any]]:
        collected: list[dict[str, Any]] = []
        deadline = time.monotonic() + timeout
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise AssertionError(
                    f"Timed out collecting frames; got {[frame.get('type') for frame in collected]}; "
                    f"stderr={list(self.stderr_lines)}"
                )
            frame = self.recv(timeout=remaining)
            collected.append(frame)
            if predicate(frame):
                return collected

    def close(self) -> None:
        if self.process.poll() is None:
            try:
                self.process.kill()
            except OSError:
                pass
        try:
            self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            pass
        if self.process.stdin is not None:
            self.process.stdin.close()

    def __enter__(self) -> _HelperProcess:
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.close()


def _require_kernel_runtime() -> None:
    pytest.importorskip("jupyter_client")
    pytest.importorskip("ipykernel")


def test_real_helper_kernel_flow(tmp_path: Path):
    _require_kernel_runtime()
    cwd = tmp_path / "notebook-work"
    cwd.mkdir()
    runtime_root = tmp_path / "runtime"
    runtime_root.mkdir(mode=0o700)
    with _HelperProcess(cwd, runtime_root) as client:
        client.send(
            {
                "type": "start",
                "cwd": str(cwd),
                "targetId": "target-test",
                "targetRevision": "rev-test",
                "generation": 1,
            }
        )
        ready = client.recv()
        assert ready["type"] == "ready"
        assert ready["protocol"] == helper.PROTOCOL_VERSION
        assert ready["pythonVersion"] == platform.python_version()
        assert ready["generation"] == 1
        assert "key" not in json.dumps(ready)
        connection_files = [
            name for name in os.listdir(runtime_root) if name.startswith("connection-")
        ]
        assert len(connection_files) == 1
        connection_path = runtime_root / connection_files[0]
        if os.name == "posix":
            assert connection_path.stat().st_mode & 0o777 == 0o600

        # Batch 1: print, cwd, interpreter identity, result, dependent state.
        client.send(
            {
                "type": "executeBatch",
                "runId": "run-1",
                "generation": 1,
                "stopOnError": True,
                "cells": [
                    {
                        "cellHandle": 1,
                        "cellId": "cell-1",
                        "sourceVersion": 1,
                        "source": 'import os, sys\nprint("hello")\nprint(os.getcwd())\nprint(sys.executable)\n6 * 7',
                        "language": "python",
                    },
                    {
                        "cellHandle": 2,
                        "cellId": "cell-2",
                        "sourceVersion": 1,
                        "source": "x = 5\nx + 1",
                        "language": "python",
                    },
                ],
            }
        )
        frames = client.collect_until(lambda frame: frame.get("type") == "batchFinished")
        types = [frame["type"] for frame in frames]
        assert "batchFinished" in types
        batch = frames[-1]
        assert batch["runId"] == "run-1"
        assert batch["status"] == "ok"
        assert batch["generation"] == 1
        outputs = [frame for frame in frames if frame.get("type") == "output"]
        stream_outputs = [
            frame for frame in outputs if frame["output"]["items"][0]["mime"] == helper.STDOUT_MIME
        ]
        assert stream_outputs
        assert {
            frame["output"]["outputId"] for frame in stream_outputs if frame["cellHandle"] == 1
        } == {stream_outputs[0]["output"]["outputId"]}
        assert all(frame["append"] is True for frame in stream_outputs)
        first_cell_text = "".join(
            item["data"]
            for frame in stream_outputs
            if frame["cellHandle"] == 1
            for item in frame["output"]["items"]
        )
        assert "hello" in first_cell_text
        assert os.path.realpath(str(cwd)) in first_cell_text
        assert sys.executable in first_cell_text

        results = [
            frame
            for frame in outputs
            if any(item["mime"] == "text/plain" for item in frame["output"]["items"])
            and frame["cellHandle"] == 1
        ]
        assert any(
            item["data"] == "42"
            for frame in results
            for item in frame["output"]["items"]
            if item["mime"] == "text/plain"
        )
        cell_finished = [frame for frame in frames if frame.get("type") == "cellFinished"]
        assert [
            (frame["cellHandle"], frame["status"], frame.get("executionCount"))
            for frame in cell_finished
        ] == [
            (1, "ok", 1),
            (2, "ok", 2),
        ]
        assert [frame["type"] for frame in frames if frame.get("type") == "executionInput"] == [
            "executionInput",
            "executionInput",
        ]

        # Batch 2: display update, deferred clear_output, and dependent variable.
        client.send(
            {
                "type": "executeBatch",
                "runId": "run-2",
                "generation": 1,
                "stopOnError": True,
                "cells": [
                    {
                        "cellHandle": 3,
                        "sourceVersion": 1,
                        "source": (
                            "from IPython.display import display, update_display, clear_output\n"
                            'display({"text/plain": "one"}, raw=True, display_id="d1")\n'
                            'update_display({"text/plain": "two"}, raw=True, display_id="d1")\n'
                            "clear_output(wait=True)\n"
                            'print("after")\n'
                            "x"
                        ),
                        "language": "python",
                    }
                ],
            }
        )
        frames = client.collect_until(lambda frame: frame.get("type") == "batchFinished")
        assert [frame["status"] for frame in frames if frame.get("type") == "cellFinished"] == [
            "ok"
        ]
        assert frames[-1]["status"] == "ok"
        outputs = [frame for frame in frames if frame.get("type") == "output"]
        updates = [frame for frame in frames if frame.get("type") == "outputUpdate"]
        clears = [frame for frame in frames if frame.get("type") == "outputClear"]
        display_output = [
            frame
            for frame in outputs
            if frame["cellHandle"] == 3
            and frame["output"]["outputId"].startswith("run-2:3:display")
        ]
        assert display_output and updates
        assert display_output[0]["output"]["outputId"] == updates[0]["outputId"]
        assert updates[0]["cellHandle"] == 3
        assert updates[0]["items"][0]["data"] == "two"
        assert clears and clears[0]["wait"] is False
        event_order = [frame["type"] for frame in frames]
        assert event_order.index("outputUpdate") < event_order.index("outputClear")
        assert any(
            frame["output"]["items"][0]["data"] == "after\n"
            for frame in outputs
            if frame["cellHandle"] == 3
        )
        result_values = [
            item["data"]
            for frame in outputs
            if frame["cellHandle"] == 3
            for item in frame["output"]["items"]
            if item["mime"] == "text/plain" and item["data"] in ("one", "two", "5")
        ]
        assert "5" in result_values

        # Explicit variable inspection: names/coarse types only. The fixed
        # expression never calls repr/str/len/attribute access on values, but its
        # silent execute request can fire registered IPython execute hooks. It
        # adds no notebook history/output events or execution counts; names over
        # 80 Unicode code points are skipped with truncation reported.
        long_variable_name = "long_" + "v" * (
            helper.VARIABLE_INSPECT_MAX_NAME_LENGTH - len("long_") + 1
        )
        assert len(long_variable_name) == helper.VARIABLE_INSPECT_MAX_NAME_LENGTH + 1
        supplementary_variable_name = "\U00020000" * 41
        assert len(supplementary_variable_name) == 41
        client.send(
            {
                "type": "executeBatch",
                "runId": "run-vars",
                "generation": 1,
                "stopOnError": True,
                "cells": [
                    {
                        "cellHandle": 9,
                        "sourceVersion": 1,
                        "source": (
                            "in_before = len(In)\n"
                            "out_before = len(Out)\n"
                            "post_execute_calls = 0\n"
                            "def _post_execute_hook():\n"
                            "    global post_execute_calls\n"
                            "    post_execute_calls += 1\n"
                            "get_ipython().events.register('post_execute', _post_execute_hook)\n"
                            "post_execute_at_cell_end = post_execute_calls\n"
                            "class Hostile:\n"
                            '    def __repr__(self): raise RuntimeError("repr called")\n'
                            '    def __str__(self): raise RuntimeError("str called")\n'
                            '    def __getattr__(self, name): raise RuntimeError("attr called")\n'
                            '    def __len__(self): raise RuntimeError("len called")\n'
                            "    @property\n"
                            '    def __class__(self): raise RuntimeError("class hook called")\n'
                            "hostile = Hostile()\n"
                            "big_list = list(range(10000))\n"
                            "secret_named = 1\n"
                            "_hidden = 42\n"
                            f"{long_variable_name} = 1\n"
                            f"{supplementary_variable_name} = 1\n"
                            "print('vars-ready')\n"
                        ),
                        "language": "python",
                    }
                ],
            }
        )
        frames = client.collect_until(lambda frame: frame.get("type") == "batchFinished")
        assert frames[-1]["status"] == "ok"
        vars_finished = [frame for frame in frames if frame.get("type") == "cellFinished"]
        assert vars_finished[-1]["executionCount"] == 4

        client.send(
            {
                "type": "inspectVariables",
                "requestId": "inspect-1",
                "generation": 1,
                "schemaVersion": 1,
            }
        )
        inspect_frames = client.collect_until(
            lambda frame: (
                frame.get("type") == "result" and frame.get("command") == "inspectVariables"
            ),
            timeout=10,
        )
        inspect = inspect_frames[-1]
        assert inspect["ok"] is True
        assert inspect["schemaVersion"] == 1
        assert inspect["generation"] == 1
        assert inspect["snapshotSequence"] == 1
        assert inspect["truncated"] is True
        variables = {entry["name"]: entry["type"] for entry in inspect["variables"]}
        assert variables["x"] == "int"
        assert variables["big_list"] == "list"
        assert variables["hostile"] == "object"
        assert variables["secret_named"] == "int"
        assert variables[supplementary_variable_name] == "int"
        assert long_variable_name not in variables
        assert "_hidden" not in variables
        assert "_post_execute_hook" not in variables
        assert "In" not in variables and "Out" not in variables
        assert "get_ipython" not in variables
        assert inspect["totalCount"] == len(inspect["variables"]) + 1
        assert not any(
            frame.get("type") in ("executionInput", "output", "cellFinished")
            for frame in inspect_frames
        )

        client.send(
            {
                "type": "executeBatch",
                "runId": "run-vars-after",
                "generation": 1,
                "stopOnError": True,
                "cells": [
                    {
                        "cellHandle": 10,
                        "sourceVersion": 1,
                        "source": (
                            "print('INVARIANT', len(In) - in_before, len(Out) - out_before)\n"
                            "print('HOOKS', post_execute_calls - post_execute_at_cell_end)\n"
                        ),
                        "language": "python",
                    }
                ],
            }
        )
        frames = client.collect_until(lambda frame: frame.get("type") == "batchFinished")
        assert frames[-1]["status"] == "ok"
        after_finished = [frame for frame in frames if frame.get("type") == "cellFinished"]
        assert after_finished[-1]["executionCount"] == 5
        after_text = "".join(
            item["data"]
            for frame in frames
            if frame.get("type") == "output"
            for item in frame["output"]["items"]
            if item["mime"] == helper.STDOUT_MIME
        )
        assert "INVARIANT 1 0" in after_text
        assert "HOOKS 2" in after_text

        client.send(
            {
                "type": "inspectVariables",
                "requestId": "inspect-2",
                "generation": 1,
                "schemaVersion": 1,
            }
        )
        inspect_again = client.collect_until(
            lambda frame: (
                frame.get("type") == "result" and frame.get("command") == "inspectVariables"
            ),
            timeout=10,
        )[-1]
        assert inspect_again["ok"] is True
        assert inspect_again["snapshotSequence"] == 2
        assert {entry["name"]: entry["type"] for entry in inspect_again["variables"]} == {
            **variables,
        }

        client.send(
            {
                "type": "inspectVariables",
                "requestId": "inspect-bad-schema",
                "generation": 1,
                "schemaVersion": 2,
            }
        )
        bad_schema = client.collect_until(
            lambda frame: (
                frame.get("type") == "result" and frame.get("command") == "inspectVariables"
            ),
            timeout=10,
        )[-1]
        assert bad_schema["ok"] is False
        assert bad_schema["error"]["code"] == "unsupported"

        # Batch 3: error output, stopOnError skipping, and batch status error.
        client.send(
            {
                "type": "executeBatch",
                "runId": "run-3",
                "generation": 1,
                "stopOnError": True,
                "cells": [
                    {
                        "cellHandle": 4,
                        "sourceVersion": 1,
                        "source": 'raise ValueError("boom")',
                        "language": "python",
                    },
                    {"cellHandle": 5, "sourceVersion": 1, "source": "y = 1", "language": "python"},
                ],
            }
        )
        frames = client.collect_until(lambda frame: frame.get("type") == "batchFinished")
        assert frames[-1]["status"] == "error"
        cell_finished = [frame for frame in frames if frame.get("type") == "cellFinished"]
        assert [(frame["cellHandle"], frame["status"]) for frame in cell_finished] == [
            (4, "error"),
            (5, "skipped"),
        ]
        error_items = [
            item
            for frame in frames
            if frame.get("type") == "output"
            for item in frame["output"]["items"]
            if item["mime"] == helper.ERROR_MIME
        ]
        assert error_items
        error_payload = json.loads(error_items[0]["data"])
        assert error_payload["name"] == "ValueError"
        assert error_payload["message"] == "boom"
        assert "ValueError" in error_payload["stack"]

        # Interrupt a sleeping cell from the main loop while the batch runs.
        started = time.monotonic()
        client.send(
            {
                "type": "executeBatch",
                "runId": "run-4",
                "generation": 1,
                "stopOnError": True,
                "cells": [
                    {
                        "cellHandle": 6,
                        "sourceVersion": 1,
                        "source": "import time\ntime.sleep(30)",
                        "language": "python",
                    }
                ],
            }
        )
        client.collect_until(lambda frame: frame.get("type") == "executionInput", timeout=15)
        client.send(
            {
                "type": "inspectVariables",
                "requestId": "inspect-busy",
                "generation": 1,
                "schemaVersion": 1,
            }
        )
        busy = client.collect_until(
            lambda frame: (
                frame.get("type") == "result" and frame.get("command") == "inspectVariables"
            ),
            timeout=10,
        )[-1]
        assert busy["ok"] is False
        assert busy["error"]["code"] == "busy"
        client.send({"type": "interrupt", "requestId": "int-1", "generation": 1})
        interrupt_result = client.collect_until(
            lambda frame: frame.get("type") == "result" and frame.get("command") == "interrupt",
            timeout=10,
        )[-1]
        assert interrupt_result["ok"] is True
        assert interrupt_result["requestId"] == "int-1"
        rest = client.collect_until(lambda frame: frame.get("type") == "batchFinished", timeout=15)
        assert rest[-1]["status"] == "interrupted"
        interrupt_cells = [frame for frame in rest if frame.get("type") == "cellFinished"]
        assert interrupt_cells and interrupt_cells[-1]["status"] == "interrupted"
        assert time.monotonic() - started < 20

        # Restart clears Python state and reports a new generation.
        client.send({"type": "restart", "requestId": "restart-1", "generation": 2})
        restart_frames = client.collect_until(
            lambda frame: frame.get("type") == "result" and frame.get("command") == "restart",
            timeout=30,
        )
        assert any(
            frame.get("type") == "ready" and frame.get("generation") == 2
            for frame in restart_frames
        )
        restart_result = restart_frames[-1]
        assert restart_result["ok"] is True
        assert restart_result["generation"] == 2
        client.send(
            {
                "type": "executeBatch",
                "runId": "run-5",
                "generation": 2,
                "stopOnError": True,
                "cells": [
                    {"cellHandle": 7, "sourceVersion": 1, "source": "x", "language": "python"}
                ],
            }
        )
        frames = client.collect_until(lambda frame: frame.get("type") == "batchFinished")
        assert frames[-1]["status"] == "error"
        assert frames[-1]["generation"] == 2
        error_items = [
            item
            for frame in frames
            if frame.get("type") == "output"
            for item in frame["output"]["items"]
            if item["mime"] == helper.ERROR_MIME
        ]
        assert error_items and json.loads(error_items[0]["data"])["name"] == "NameError"

        # Unsupported interactive input becomes an error rather than a hung cell.
        client.send(
            {
                "type": "executeBatch",
                "runId": "run-6",
                "generation": 2,
                "stopOnError": True,
                "cells": [
                    {
                        "cellHandle": 8,
                        "sourceVersion": 1,
                        "source": "input('value?')",
                        "language": "python",
                    }
                ],
            }
        )
        frames = client.collect_until(
            lambda frame: frame.get("type") == "batchFinished", timeout=15
        )
        assert frames[-1]["status"] == "error"
        assert any(
            frame.get("type") == "output"
            and any(item["mime"] == helper.ERROR_MIME for item in frame["output"]["items"])
            for frame in frames
        )

        # Shutdown stops the kernel, responds, exits, and removes connection files.
        client.send({"type": "shutdown", "requestId": "shutdown-1", "generation": 2})
        shutdown_frames = client.collect_until(
            lambda frame: frame.get("type") == "result" and frame.get("command") == "shutdown",
            timeout=20,
        )
        assert shutdown_frames[-1]["ok"] is True
        assert client.process.wait(timeout=20) == 0
        assert not [
            name for name in os.listdir(runtime_root) if name.startswith(("connection-", "k-"))
        ]
