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

"""Tests for the persistent framed selection REPL runner (stdlib only)."""

from __future__ import annotations

import json
import os
import select
import struct
import subprocess
import sys
from pathlib import Path

import pytest

RUNNER = Path(__file__).resolve().parents[2] / "python" / "repl_runner.py"
MAX_OUTPUT_BYTES = 8 * 1024 * 1024


def encode_frame(frame: dict) -> bytes:
    payload = json.dumps(frame, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return struct.pack(">I", len(payload)) + payload


class ReplProcess:
    def __init__(self, cwd: str | None = None) -> None:
        args = [sys.executable, "-u", "-I", str(RUNNER)]
        if cwd is not None:
            args.extend(["--cwd", cwd])
        self.proc = subprocess.Popen(
            args,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            bufsize=0,
        )
        self._stdout = self.proc.stdout
        assert self._stdout is not None
        assert self.proc.stdin is not None

    def send_frame(self, frame: dict) -> None:
        assert self.proc.stdin is not None
        self.proc.stdin.write(encode_frame(frame))
        self.proc.stdin.flush()

    def send_raw(self, data: bytes) -> None:
        assert self.proc.stdin is not None
        self.proc.stdin.write(data)
        self.proc.stdin.flush()

    def _read_exact(self, size: int, timeout: float) -> bytes:
        assert self._stdout is not None
        fd = self._stdout.fileno()
        chunks = b""
        deadline = timeout
        while len(chunks) < size:
            ready, _, _ = select.select([fd], [], [], deadline)
            if not ready:
                raise AssertionError("timed out waiting for a REPL frame")
            chunk = os.read(fd, size - len(chunks))
            if not chunk:
                raise EOFError("REPL stdout closed before frame payload")
            chunks += chunk
            deadline = 1.0
        return chunks

    def read_frame(self, timeout: float = 10.0) -> dict:
        header = self._read_exact(4, timeout)
        length = struct.unpack(">I", header)[0]
        payload = self._read_exact(length, timeout)
        return json.loads(payload.decode("utf-8"))

    def execute(self, source: str, request_id: str = "req-1") -> tuple[list[dict], dict]:
        self.send_frame(
            {"v": 1, "id": request_id, "kind": "execute", "payload": {"source": source}}
        )
        output: list[dict] = []
        while True:
            frame = self.read_frame()
            if frame.get("kind") == "result":
                return output, frame
            output.append(frame)

    def output_text(self, frames: list[dict], stream: str | None = None) -> str:
        return "".join(
            frame.get("text", "")
            for frame in frames
            if frame.get("kind") == "output" and (stream is None or frame.get("stream") == stream)
        )

    def close_stdin(self) -> None:
        if self.proc.stdin is not None:
            self.proc.stdin.close()

    def stop(self) -> None:
        if self.proc.poll() is None:
            try:
                self.proc.terminate()
            except Exception:
                pass
        try:
            self.proc.wait(timeout=5)
        except Exception:
            self.proc.kill()
            self.proc.wait(timeout=5)
        for stream in (self.proc.stdin, self.proc.stdout, self.proc.stderr):
            if stream is not None:
                try:
                    stream.close()
                except Exception:
                    pass


@pytest.fixture
def repl(tmp_path: Path):
    process = ReplProcess(str(tmp_path))
    try:
        yield process
    finally:
        process.stop()


def test_persistent_namespace_prints_and_streams(repl: ReplProcess) -> None:
    output, result = repl.execute("x = 21\nprint('hello')", "a")
    assert result == {"v": 1, "kind": "result", "id": "a", "ok": True}
    assert all(frame["id"] == "a" for frame in output)
    assert repl.output_text(output, "stdout") == "hello\n"

    output, result = repl.execute("x * 2", "b")
    assert result["ok"] is True
    assert repl.output_text(output, "stdout") == "42\n"

    output, result = repl.execute("print(f'x={x}')", "c")
    assert result["ok"] is True
    assert repl.output_text(output, "stdout") == "x=21\n"

    output, result = repl.execute("import sys\nprint('out')\nprint('err', file=sys.stderr)", "d")
    assert result["ok"] is True
    assert "out\n" in repl.output_text(output, "stdout")
    assert "err\n" in repl.output_text(output, "stderr")


def test_multiline_blocks_and_function_state(repl: ReplProcess) -> None:
    output, result = repl.execute("def add(a, b):\n    return a + b\n\nprint(add(2, 3))", "m1")
    assert result["ok"] is True
    assert repl.output_text(output, "stdout") == "5\n"

    output, result = repl.execute("add(4, 5)", "m2")
    assert result["ok"] is True
    assert repl.output_text(output, "stdout") == "9\n"

    output, result = repl.execute("None", "m3")
    assert result["ok"] is True
    assert output == []


def test_last_expression_display_with_preceding_statements(repl: ReplProcess) -> None:
    output, result = repl.execute("a = 5\nb = 6\na + b", "e1")
    assert result["ok"] is True
    assert repl.output_text(output, "stdout") == "11\n"

    output, result = repl.execute("print(_)", "e2")
    assert result["ok"] is True
    assert repl.output_text(output, "stdout") == "11\n"


def test_exception_and_syntax_error_keep_process_alive(repl: ReplProcess) -> None:
    output, result = repl.execute("raise ValueError('boom')", "x1")
    assert result["ok"] is False
    error = result["error"]
    assert error["name"] == "ValueError"
    assert error["message"] == "boom"
    assert "<selection>" in error["traceback"]
    assert "ValueError: boom" in error["traceback"]

    output, result = repl.execute("def broken(:\n    pass", "x2")
    assert result["ok"] is False
    assert result["error"]["name"] == "SyntaxError"
    assert "<selection>" in result["error"]["traceback"]

    output, result = repl.execute("print('alive')", "x3")
    assert result["ok"] is True
    assert repl.output_text(output, "stdout") == "alive\n"


def test_unicode_and_cwd_and_relative_file(tmp_path: Path) -> None:
    (tmp_path / "data.txt").write_text("relative-ok", encoding="utf-8")
    repl = ReplProcess(str(tmp_path))
    try:
        output, result = repl.execute(
            "import os\nprint(os.path.realpath(os.getcwd()))\n"
            "print(open('data.txt').read().strip())\n"
            "print('héllo 🚀')",
            "u1",
        )
        assert result["ok"] is True
        text = repl.output_text(output, "stdout")
        assert os.path.realpath(str(tmp_path)) in text
        assert "relative-ok" in text
        assert "héllo 🚀" in text
    finally:
        repl.stop()


def test_output_is_bounded_and_truncated(repl: ReplProcess) -> None:
    source = f"import sys\nsys.stdout.write('x' * {MAX_OUTPUT_BYTES + 4096})"
    output, result = repl.execute(source, "big")
    assert result["ok"] is True
    stdout_text = repl.output_text(output, "stdout")
    stderr_text = repl.output_text(output, "stderr")
    assert len(stdout_text.encode("utf-8")) <= MAX_OUTPUT_BYTES
    assert len(stdout_text) == MAX_OUTPUT_BYTES
    assert "truncated" in stderr_text.lower()
    notices = [
        frame
        for frame in output
        if frame.get("kind") == "output" and "truncated" in frame.get("text", "").lower()
    ]
    assert len(notices) == 1

    output, result = repl.execute("print('after')", "after")
    assert result["ok"] is True
    assert repl.output_text(output, "stdout") == "after\n"


def test_shutdown_and_eof_exit_zero() -> None:
    repl = ReplProcess()
    try:
        repl.send_frame({"v": 1, "id": "s1", "kind": "shutdown"})
        frame = repl.read_frame()
        assert frame == {"v": 1, "kind": "result", "id": "s1", "ok": True}
        assert repl.proc.wait(timeout=5) == 0
    finally:
        repl.stop()

    repl = ReplProcess()
    try:
        repl.close_stdin()
        assert repl.proc.wait(timeout=5) == 0
    finally:
        repl.stop()


def test_protocol_errors_and_unknown_version_are_structured(repl: ReplProcess) -> None:
    repl.send_frame({"v": 99, "id": "bad-v", "kind": "execute", "payload": {"source": "1"}})
    frame = repl.read_frame()
    assert frame["kind"] == "result"
    assert frame["id"] == "bad-v"
    assert frame["ok"] is False
    assert frame["error"]["name"] == "ProtocolError"

    raw = b'{"v": 1, "id": "raw", "kind":'
    repl.send_raw(struct.pack(">I", len(raw)) + raw)
    frame = repl.read_frame()
    assert frame["kind"] == "result"
    assert frame["ok"] is False
    assert frame["id"] is None
    assert "JSON" in frame["error"]["message"]

    repl.send_frame({"v": 1, "id": "unknown-kind", "kind": "wat"})
    frame = repl.read_frame()
    assert frame["ok"] is False
    assert frame["id"] == "unknown-kind"

    output, result = repl.execute("print('recovered')", "ok")
    assert result["ok"] is True
    assert repl.output_text(output, "stdout") == "recovered\n"


def test_unknown_version_keeps_process_alive(repl: ReplProcess) -> None:
    repl.send_frame({"v": 2, "id": "v2", "kind": "execute", "payload": {"source": "1"}})
    frame = repl.read_frame()
    assert frame["ok"] is False
    assert frame["id"] == "v2"
    output, result = repl.execute("6 * 7", "alive")
    assert result["ok"] is True
    assert repl.output_text(output, "stdout") == "42\n"


def test_oversized_frame_rejected_before_allocation_and_exits() -> None:
    repl = ReplProcess()
    try:
        repl.send_raw(struct.pack(">I", 8 * 1024 * 1024 + 1))
        frame = repl.read_frame()
        assert frame["kind"] == "result"
        assert frame["ok"] is False
        assert frame["error"]["name"] == "ProtocolError"
        assert "maximum" in frame["error"]["message"].lower()
        assert repl.proc.wait(timeout=5) == 1
    finally:
        repl.stop()


def test_invalid_cwd_reports_startup_error(tmp_path: Path) -> None:
    repl = ReplProcess(str(tmp_path / "missing-dir"))
    try:
        frame = repl.read_frame()
        assert frame["kind"] == "result"
        assert frame["ok"] is False
        assert frame["error"]["name"] == "StartupError"
        assert repl.proc.wait(timeout=5) == 1
    finally:
        repl.stop()
