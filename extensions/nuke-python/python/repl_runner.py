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

"""Persistent framed selection REPL runner.

Launched with the target interpreter in isolated mode::

    python -u -I repl_runner.py --cwd <dir>

Protocol frames are length-prefixed UTF-8 JSON objects (4-byte big-endian
unsigned length followed by the JSON payload) on stdin/stdout only. User
``sys.stdout``/``sys.stderr`` writes are redirected through framed writers so
prints cannot corrupt protocol frames. Commands::

    {"v": 1, "id": "...", "kind": "execute", "payload": {"source": "..."}}
    {"v": 1, "id": "...", "kind": "shutdown"}

Output frames use ``{"v": 1, "kind": "output", "id", "stream", "text"}`` and
each execute ends with ``{"v": 1, "kind": "result", "id", "ok", ...}``.
"""

from __future__ import annotations

import ast
import builtins
import io
import json
import os
import sys
import threading
import traceback
from typing import Any

PROTOCOL_VERSION = 1

# Mirrors PYTHON_TOOL_LIMITS in src/common/nuke-python-protocol.ts.
MAX_FRAME_BYTES = 8 * 1024 * 1024
MAX_OUTPUT_BYTES = 8 * 1024 * 1024
MAX_TRACEBACK_CHARS = 16 * 1024
MAX_ERROR_MESSAGE_CHARS = 4 * 1024
MAX_OUTPUT_CHUNK_CHARS = 16 * 1024
SELECTION_FILENAME = "<selection>"


class ProtocolClosed(Exception):
    """Raised when the parent closed the protocol stream."""


def bounded_text(value: Any, limit: int) -> str:
    """Return a text representation bounded to ``limit`` characters."""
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


def encode_frame(frame: dict[str, Any]) -> bytes:
    """Encode one JSON object as a length-prefixed UTF-8 frame."""
    if not isinstance(frame, dict):
        raise ValueError("Frame must be a JSON object")
    payload = json.dumps(frame, ensure_ascii=False, separators=(",", ":")).encode(
        "utf-8", "replace"
    )
    if len(payload) > MAX_FRAME_BYTES:
        raise ValueError(f"Frame exceeds maximum size of {MAX_FRAME_BYTES} bytes")
    return len(payload).to_bytes(4, "big") + payload


def _read_exact(stream: Any, size: int) -> bytes | None:
    chunks: list[bytes] = []
    remaining = size
    while remaining > 0:
        try:
            chunk = stream.read(remaining)
        except Exception:
            return None
        if not chunk:
            if not chunks:
                return None
            return None
        chunks.append(chunk)
        remaining -= len(chunk)
    return b"".join(chunks)


class Protocol:
    """Thread-safe framed writer on the saved original stdout buffer."""

    def __init__(self, out_stream: Any) -> None:
        self._out = out_stream
        self._lock = threading.Lock()

    def send(self, frame: dict[str, Any]) -> None:
        try:
            data = encode_frame(frame)
        except Exception:
            fallback = {
                "v": PROTOCOL_VERSION,
                "kind": "result",
                "id": frame.get("id") if isinstance(frame, dict) else None,
                "ok": False,
                "error": {
                    "name": "ProtocolError",
                    "message": "Protocol frame could not be encoded.",
                },
            }
            data = encode_frame(fallback)
        with self._lock:
            try:
                self._out.write(data)
                self._out.flush()
            except Exception:
                raise ProtocolClosed() from None


class _ExecutionState:
    def __init__(self, request_id: Any) -> None:
        self.request_id = request_id
        self.output_bytes = 0
        self.truncated = False


class StreamWriter:
    """Minimal text stream that forwards user output as protocol frames."""

    encoding = "utf-8"
    errors = "replace"

    def __init__(self, runner: Runner, stream: str) -> None:
        self._runner = runner
        self._stream = stream

    def write(self, text: Any) -> int:
        if text is None:
            return 0
        if not isinstance(text, str):
            text = str(text)
        if not text:
            return 0
        self._runner.write_user_output(self._stream, text)
        return len(text)

    def writelines(self, lines: Any) -> None:
        for line in lines:
            self.write(line)

    def flush(self) -> None:
        return None

    def isatty(self) -> bool:
        return False

    def writable(self) -> bool:
        return True

    def readable(self) -> bool:
        return False

    def seekable(self) -> bool:
        return False

    def fileno(self) -> int:
        raise OSError("Interactive stream is not backed by a file descriptor")


class Runner:
    """Owns the persistent namespace, streams and framed command loop."""

    def __init__(self, protocol: Protocol) -> None:
        self._protocol = protocol
        self._output_lock = threading.RLock()
        self._active_state: _ExecutionState | None = None
        self._last_state: _ExecutionState | None = None
        self._last_request_id: Any = None
        self.namespace: dict[str, Any] = {
            "__name__": "__main__",
            "__doc__": None,
            "__package__": None,
            "__loader__": None,
            "__spec__": None,
            "__builtins__": dict(vars(builtins)),
        }

    def install_streams(self) -> None:
        sys.stdout = StreamWriter(self, "stdout")  # type: ignore[assignment]
        sys.stderr = StreamWriter(self, "stderr")  # type: ignore[assignment]
        sys.stdin = io.StringIO("")
        sys.displayhook = self._displayhook

    def _displayhook(self, value: Any) -> None:
        if value is None:
            return
        self.namespace["_"] = value
        text = repr(value)
        sys.stdout.write(text + "\n")

    def _next_state_for_output(self) -> _ExecutionState | None:
        state = self._active_state if self._active_state is not None else self._last_state
        return state

    def _emit_truncation(self, state: _ExecutionState) -> None:
        if state.truncated:
            return
        state.truncated = True
        notice = f"\n[nuke-python] Output truncated after {MAX_OUTPUT_BYTES} bytes.\n"
        self._protocol.send(
            {
                "v": PROTOCOL_VERSION,
                "kind": "output",
                "id": state.request_id,
                "stream": "stderr",
                "text": notice,
            }
        )

    def write_user_output(self, stream: str, text: str) -> None:
        with self._output_lock:
            state = self._next_state_for_output()
            if state is None:
                return
            encoded = text.encode("utf-8", "replace")
            remaining = MAX_OUTPUT_BYTES - state.output_bytes
            if remaining <= 0:
                self._emit_truncation(state)
                return
            cut = len(encoded) > remaining
            if cut:
                allowed = encoded[:remaining].decode("utf-8", "ignore")
                state.output_bytes += len(allowed.encode("utf-8"))
            else:
                allowed = text
                state.output_bytes += len(encoded)
            if allowed:
                for start in range(0, len(allowed), MAX_OUTPUT_CHUNK_CHARS):
                    chunk = allowed[start : start + MAX_OUTPUT_CHUNK_CHARS]
                    self._protocol.send(
                        {
                            "v": PROTOCOL_VERSION,
                            "kind": "output",
                            "id": state.request_id,
                            "stream": stream,
                            "text": chunk,
                        }
                    )
            if cut:
                self._emit_truncation(state)

    def _error_payload(self, error_type: BaseException) -> dict[str, str]:
        return {
            "name": type(error_type).__name__,
            "message": bounded_text(str(error_type), MAX_ERROR_MESSAGE_CHARS),
            "traceback": bounded_text(traceback.format_exc(), MAX_TRACEBACK_CHARS),
        }

    def execute(self, request_id: Any, source: str) -> None:
        state = _ExecutionState(request_id)
        with self._output_lock:
            self._active_state = state
            self._last_state = state
            self._last_request_id = request_id
        ok = True
        error: dict[str, str] | None = None
        try:
            if source.strip():
                tree = ast.parse(source, filename=SELECTION_FILENAME, mode="exec")
                if tree.body and isinstance(tree.body[-1], ast.Expr):
                    preceding = ast.Module(body=tree.body[:-1], type_ignores=[])
                    ast.fix_missing_locations(preceding)
                    if preceding.body:
                        code = compile(preceding, SELECTION_FILENAME, "exec")
                        exec(code, self.namespace, self.namespace)
                    expression = ast.Expression(body=tree.body[-1].value)
                    ast.fix_missing_locations(expression)
                    code = compile(expression, SELECTION_FILENAME, "eval")
                    value = eval(code, self.namespace, self.namespace)
                    self._displayhook(value)
                else:
                    ast.fix_missing_locations(tree)
                    code = compile(tree, SELECTION_FILENAME, "exec")
                    exec(code, self.namespace, self.namespace)
        except ProtocolClosed:
            raise
        except BaseException as exc:  # noqa: BLE001 - keep the persistent runner alive
            ok = False
            error = self._error_payload(exc)
        finally:
            with self._output_lock:
                if self._active_state is state:
                    self._active_state = None
        result: dict[str, Any] = {
            "v": PROTOCOL_VERSION,
            "kind": "result",
            "id": request_id,
            "ok": ok,
        }
        if error is not None:
            result["error"] = error
        self._protocol.send(result)

    def send_error(self, request_id: Any, name: str, message: str) -> None:
        self._protocol.send(
            {
                "v": PROTOCOL_VERSION,
                "kind": "result",
                "id": request_id,
                "ok": False,
                "error": {"name": name, "message": bounded_text(message, MAX_ERROR_MESSAGE_CHARS)},
            }
        )

    def serve(self, in_stream: Any) -> int:
        while True:
            header = _read_exact(in_stream, 4)
            if header is None:
                return 0
            length = int.from_bytes(header, "big")
            if length > MAX_FRAME_BYTES:
                self.send_error(
                    None,
                    "ProtocolError",
                    f"Frame length exceeds maximum of {MAX_FRAME_BYTES} bytes.",
                )
                return 1
            payload = _read_exact(in_stream, length)
            if payload is None:
                return 0
            try:
                frame = json.loads(payload.decode("utf-8"))
            except Exception:
                self.send_error(None, "ProtocolError", "Invalid JSON frame.")
                continue
            if not isinstance(frame, dict):
                self.send_error(None, "ProtocolError", "Frame must be a JSON object.")
                continue
            raw_id = frame.get("id")
            frame_id = (
                raw_id if isinstance(raw_id, (str, int)) and not isinstance(raw_id, bool) else None
            )
            if frame.get("v") != PROTOCOL_VERSION:
                self.send_error(frame_id, "ProtocolError", "Unsupported protocol version.")
                continue
            kind = frame.get("kind")
            if kind == "shutdown":
                self._protocol.send(
                    {"v": PROTOCOL_VERSION, "kind": "result", "id": frame_id, "ok": True}
                )
                return 0
            if kind == "execute":
                payload_obj = frame.get("payload")
                source = payload_obj.get("source") if isinstance(payload_obj, dict) else None
                if not isinstance(source, str):
                    self.send_error(frame_id, "ProtocolError", "Execute payload is missing source.")
                    continue
                self.execute(frame_id, source)
                continue
            self.send_error(frame_id, "ProtocolError", "Unsupported command kind.")


def _parse_cwd(argv: list[str]) -> str:
    cwd = os.getcwd()
    index = 0
    while index < len(argv):
        arg = argv[index]
        if arg == "--cwd":
            if index + 1 >= len(argv):
                raise ValueError("Missing value for --cwd.")
            cwd = argv[index + 1]
            index += 2
            continue
        raise ValueError("Unknown command line argument.")
    if not cwd:
        raise ValueError("Missing value for --cwd.")
    if not os.path.isdir(cwd):
        raise FileNotFoundError("Working directory is unavailable.")
    return cwd


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else list(argv)
    original_stdout = sys.stdout
    original_stdin = sys.stdin
    out_stream = getattr(original_stdout, "buffer", original_stdout)
    in_stream = getattr(original_stdin, "buffer", original_stdin)
    protocol = Protocol(out_stream)
    try:
        cwd = _parse_cwd(args)
        os.chdir(cwd)
    except Exception as exc:
        protocol.send(
            {
                "v": PROTOCOL_VERSION,
                "kind": "result",
                "id": None,
                "ok": False,
                "error": {
                    "name": "StartupError",
                    "message": bounded_text(str(exc) or "Unable to start REPL runner.", 1024),
                },
            }
        )
        return 1
    runner = Runner(protocol)
    runner.install_streams()
    try:
        return runner.serve(in_stream)
    except ProtocolClosed:
        return 0
    finally:
        try:
            out_stream.flush()
        except Exception:
            pass


if __name__ == "__main__":
    sys.exit(main())
