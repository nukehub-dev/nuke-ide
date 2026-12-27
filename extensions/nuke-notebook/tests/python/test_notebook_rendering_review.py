"""Independent adversarial probes for the bounded notebook widget transport."""

from __future__ import annotations

import asyncio
import os
import queue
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


class _FakeWriter:
    def __init__(self) -> None:
        self.frames: list[dict[str, Any]] = []

    def send(self, frame: dict[str, Any]) -> None:
        self.frames.append(frame)


def _slider_state(**overrides: Any) -> dict[str, Any]:
    state: dict[str, Any] = {
        "_model_module": helper.WIDGET_ALLOWED_MODULE,
        "_model_name": "IntSliderModel",
        "_model_module_version": "2.0.0",
        "description": "Level",
        "disabled": False,
        "value": 4,
        "min": 0,
        "max": 10,
        "step": 2,
    }
    state.update(overrides)
    return state


def _open_message(
    comm_id: str = "comm-1", *, state: dict[str, Any] | None = None
) -> dict[str, Any]:
    return {
        "msg_type": "comm_open",
        "parent_header": {"msg_id": "exec-1"},
        "content": {
            "comm_id": comm_id,
            "target_name": "jupyter.widget",
            "data": {
                "state": _slider_state() if state is None else state,
                "buffer_paths": [],
            },
        },
        "buffers": [],
    }


def _runner_with_fake_kernel(emitted: list[dict[str, Any]]):
    runner = helper.KernelRunner("/tmp", "/tmp", 1, emitted.append)

    class FakeShellChannel:
        def __init__(self) -> None:
            self.sent: list[dict[str, Any]] = []

        def send(self, message: dict[str, Any]) -> None:
            self.sent.append(message)

    shell = FakeShellChannel()

    class FakeSession:
        counter = 0

        def msg(self, msg_type: str, content: dict[str, Any]) -> dict[str, Any]:
            FakeSession.counter += 1
            return {
                "header": {"msg_type": msg_type, "msg_id": f"msg-{FakeSession.counter}"},
                "content": content,
                "buffers": [],
            }

    runner.kc = type(
        "FakeKernelClient",
        (),
        {"shell_channel": shell, "session": FakeSession()},
    )()
    runner.km = type(
        "FakeKernelManager",
        (),
        {
            "has_kernel": True,
            "provisioner": type(
                "FakeProvisioner",
                (),
                {"process": type("Proc", (), {"poll": staticmethod(lambda: None)})()},
            )(),
        },
    )()
    return runner, shell


def test_widget_update_unknown_schema_or_request_id_fails_closed() -> None:
    writer = _FakeWriter()
    server = helper.HelperServer(writer, "/tmp")
    good = {
        "requestId": "req-1",
        "schemaVersion": helper.WIDGET_PROTOCOL_VERSION,
        "generation": 1,
        "commId": "comm-1",
        "modelId": "comm-1",
        "intent": {"kind": "set-number", "value": 6},
    }
    for bad in (
        {**good, "schemaVersion": helper.WIDGET_PROTOCOL_VERSION + 1},
        {k: v for k, v in good.items() if k != "schemaVersion"},
        {**good, "schemaVersion": str(helper.WIDGET_PROTOCOL_VERSION)},
        {**good, "requestId": ""},
        {**good, "requestId": "r" * 201},
        {**good, "requestId": 7},
    ):
        asyncio.run(server.widget_update(bad))
        frame = writer.frames[-1]
        assert frame["type"] == "result"
        assert frame["command"] == "widgetUpdate"
        assert frame["ok"] is False
        assert frame["error"]["code"] == "unsupported"


def test_float_slider_tiny_exponential_step_grid_accepts_on_grid_and_rejects_rounded_off_grid() -> (
    None
):
    record = helper.build_live_widget_record(
        "comm-float",
        data={
            "state": _slider_state(
                _model_name="FloatSliderModel",
                description="Tiny",
                value=0,
                min=0,
                max=1e-5,
                step=2.5e-7,
            ),
            "buffer_paths": [],
        },
        origin={"runId": "run-1", "cellHandle": 1},
    )
    assert record is not None
    ok, payload, error = helper.validate_live_widget_intent(
        record, {"kind": "set-number", "value": 7.5e-7}
    )
    assert ok and error is None and payload is not None
    assert payload["state"]["value"] == 7.5e-7
    # 8e-7 is what a stepDecimals(2.5e-7)=7 frontend round would send.
    ok, payload, error = helper.validate_live_widget_intent(
        record, {"kind": "set-number", "value": 8e-7}
    )
    assert ok is False and payload is None and error


def test_build_live_widget_record_strict_allowlist_prototype_state_and_dropdown_labels() -> None:
    origin = {"runId": "run-1", "cellHandle": 2}
    state = _slider_state(value=3, __proto__={"value": 99}, extra="ignored")
    record = helper.build_live_widget_record(
        "comm-1", data={"state": state, "buffer_paths": []}, origin=origin
    )
    assert record is not None
    assert record["value"] == 3
    public = helper.public_live_widget_state(record)
    assert "extra" not in public and "__proto__" not in public
    assert set(public) == {
        "commId",
        "modelId",
        "module",
        "modelName",
        "moduleVersion",
        "description",
        "disabled",
        "revision",
        "origin",
        "kind",
        "numericKind",
        "value",
        "min",
        "max",
        "step",
    }

    dropdown = _slider_state(
        _model_name="DropdownModel",
        _options_labels=["A\x00B", 2],
        index=1,
    )
    record = helper.build_live_widget_record(
        "dd", data={"state": dropdown, "buffer_paths": []}, origin=origin
    )
    assert record is not None
    assert record["options"] == [{"label": "A B", "value": 0}, {"label": "2", "value": 1}]
    for bad_labels in ([], ["A", True], ["A", {"nested": 1}], ["A", ""]):
        bad = {**dropdown, "_options_labels": bad_labels}
        assert (
            helper.build_live_widget_record(
                "dd", data={"state": bad, "buffer_paths": []}, origin=origin
            )
            is None
        )
    for model_name in ("VBoxModel", "SliderStyleModel", "__proto__"):
        bad = _slider_state(_model_name=model_name)
        assert (
            helper.build_live_widget_record(
                "x", data={"state": bad, "buffer_paths": []}, origin=origin
            )
            is None
        )
    # Received comm_msg echo_update is accepted while request_state and buffers are rejected.
    emitted: list[dict[str, Any]] = []
    runner, _ = _runner_with_fake_kernel(emitted)
    runner._active_execution = {"runId": "run-1", "cellHandle": 1, "msg_id": "exec-1"}
    runner._handle_widget_comm(_open_message("comm-1"))
    assert len(emitted) == 1
    runner._handle_widget_comm(
        {
            "msg_type": "comm_msg",
            "content": {
                "comm_id": "comm-1",
                "data": {"method": "echo_update", "state": {"value": 6}, "buffer_paths": []},
            },
            "buffers": [],
        }
    )
    assert len(emitted) == 2 and emitted[-1]["model"]["value"] == 6
    for frame in (
        {
            "msg_type": "comm_msg",
            "content": {
                "comm_id": "comm-1",
                "data": {"method": "request_state", "state": {"value": 8}},
            },
        },
        {
            "msg_type": "comm_msg",
            "content": {"comm_id": "comm-1", "data": {"method": "update", "state": {"value": 8}}},
            "buffers": [b"payload"],
        },
        {
            "msg_type": "comm_msg",
            "content": {
                "comm_id": "comm-1",
                "data": {"method": "update", "state": {"value": 8}, "buffer_paths": [["x", 0]]},
            },
        },
    ):
        runner._handle_widget_comm(frame)
    assert len(emitted) == 2
    assert runner._widgets["comm-1"]["value"] == 6


def test_send_widget_update_uses_only_one_comm_msg_and_no_execute() -> None:
    emitted: list[dict[str, Any]] = []
    runner, shell = _runner_with_fake_kernel(emitted)
    runner._active_execution = {"runId": "run-1", "cellHandle": 1, "msg_id": "exec-1"}
    runner._handle_widget_comm(_open_message("comm-1"))
    runner._active_execution = None
    ok, error = asyncio.run(
        runner.send_widget_update(1, "comm-1", "comm-1", {"kind": "set-number", "value": 6})
    )
    assert (ok, error) == (True, None)
    assert len(shell.sent) == 1
    sent = shell.sent[0]
    assert sent["header"]["msg_type"] == "comm_msg"
    assert sent["content"] == {
        "comm_id": "comm-1",
        "data": {"method": "update", "state": {"value": 6}, "buffer_paths": []},
    }
    assert all(message["header"]["msg_type"] != "execute_request" for message in shell.sent)


# ---------------------------------------------------------------------------
# Real kernel integration probe (skips unless the isolated runtime has ipywidgets)
# ---------------------------------------------------------------------------


class _HelperProcess:
    def __init__(self, cwd: Path, runtime_root: Path) -> None:
        self.process = subprocess.Popen(
            [
                sys.executable,
                "-I",
                str(Path(__file__).resolve().parents[2] / "python" / "notebook_helper.py"),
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
        assert self.process.stdout is not None
        buffer = b""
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
                except helper.FrameError:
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
            raise AssertionError(f"timed out; stderr={list(self.stderr_lines)}") from exc

    def collect_until(
        self, predicate: Callable[[dict[str, Any]], bool], timeout: float = 30.0
    ) -> list[dict[str, Any]]:
        collected: list[dict[str, Any]] = []
        deadline = time.monotonic() + timeout
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise AssertionError(
                    f"timed out; got {[f.get('type') for f in collected]}; stderr={list(self.stderr_lines)}"
                )
            frame = self.recv(remaining)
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

    def __exit__(self, *_exc: Any) -> None:
        self.close()


def test_real_widget_update_events_callbacks_and_no_extra_execute(tmp_path: Path) -> None:
    pytest.importorskip("jupyter_client")
    pytest.importorskip("ipykernel")
    pytest.importorskip("ipywidgets")
    isolated = subprocess.run(
        [sys.executable, "-I", "-c", "import jupyter_client, ipykernel, ipywidgets"],
        capture_output=True,
        text=True,
        timeout=30,
    )
    if isolated.returncode != 0:
        pytest.skip("the helper runs with python -I without widget runtime packages")
    cwd = tmp_path / "work"
    cwd.mkdir()
    runtime = tmp_path / "runtime"
    runtime.mkdir(mode=0o700)
    with _HelperProcess(cwd, runtime) as client:
        client.send(
            {
                "type": "start",
                "cwd": str(cwd),
                "targetId": "target-test",
                "targetRevision": "rev-test",
                "generation": 1,
            }
        )
        assert client.recv()["type"] == "ready"
        client.send(
            {
                "type": "executeBatch",
                "runId": "run-setup",
                "generation": 1,
                "stopOnError": True,
                "cells": [
                    {
                        "cellHandle": 1,
                        "sourceVersion": 1,
                        "source": (
                            "import ipywidgets as widgets\n"
                            "from IPython.display import display\n"
                            "hits = []\n"
                            "slider = widgets.IntSlider(value=2, min=0, max=10, step=2, description='Level')\n"
                            "slider.observe(lambda change: hits.append(change['new']), names='value')\n"
                            "display(slider)\n"
                        ),
                        "language": "python",
                    }
                ],
            }
        )
        setup = client.collect_until(lambda frame: frame.get("type") == "batchFinished")
        assert setup[-1]["status"] == "ok", setup[-1]
        assert [f["executionCount"] for f in setup if f.get("type") == "cellFinished"] == [1]
        states = [f for f in setup if f.get("type") == "widgetEvent" and f.get("action") == "state"]
        assert len(states) == 1
        comm_id = states[0]["model"]["commId"]
        assert states[0]["model"]["value"] == 2
        client.send(
            {
                "type": "widgetUpdate",
                "requestId": "update-1",
                "schemaVersion": helper.WIDGET_PROTOCOL_VERSION,
                "generation": 1,
                "commId": comm_id,
                "modelId": comm_id,
                "intent": {"kind": "set-number", "value": 6},
            }
        )
        update_frames = client.collect_until(
            lambda frame: frame.get("type") == "result" and frame.get("requestId") == "update-1"
        )
        assert update_frames[-1]["ok"] is True, update_frames[-1]
        if not any(
            f.get("type") == "widgetEvent" and f.get("model", {}).get("value") == 6
            for f in update_frames
        ):
            update_frames += client.collect_until(
                lambda frame: (
                    frame.get("type") == "widgetEvent" and frame.get("model", {}).get("value") == 6
                )
            )
        assert any(
            f.get("type") == "widgetEvent" and f.get("model", {}).get("value") == 6
            for f in update_frames
        ), update_frames
        assert not any(f.get("type") == "executionInput" for f in update_frames)
        client.send(
            {
                "type": "executeBatch",
                "runId": "run-verify",
                "generation": 1,
                "stopOnError": True,
                "cells": [
                    {
                        "cellHandle": 2,
                        "sourceVersion": 1,
                        "source": (
                            "assert slider.value == 6, slider.value\n"
                            "assert hits == [6], hits\n"
                            "print('verified')\n"
                        ),
                        "language": "python",
                    }
                ],
            }
        )
        verify = client.collect_until(lambda frame: frame.get("type") == "batchFinished")
        assert verify[-1]["status"] == "ok", verify
        assert [f["executionCount"] for f in verify if f.get("type") == "cellFinished"] == [2]
        inputs = [f for f in setup + update_frames + verify if f.get("type") == "executionInput"]
        assert [f["runId"] for f in inputs] == ["run-setup", "run-verify"]
        text = "".join(
            item["data"]
            for frame in verify
            if frame.get("type") == "output"
            for item in frame["output"]["items"]
            if item["mime"] == helper.STDOUT_MIME
        )
        assert "verified" in text


def test_widget_module_version_and_dropdown_label_values_are_strictly_validated() -> None:
    origin = {"runId": "run-1", "cellHandle": 1}
    for bad_version in ("2.", "2", "2.x.0", "3.0.0", "2.0"):
        record = helper.build_live_widget_record(
            "comm-1",
            data={"state": _slider_state(_model_module_version=bad_version), "buffer_paths": []},
            origin=origin,
        )
        assert record is None, bad_version
    for bad_label in (float("nan"), float("inf"), float("-inf")):
        record = helper.build_live_widget_record(
            "comm-1",
            data={
                "state": _slider_state(
                    _model_name="DropdownModel",
                    _options_labels=[bad_label],
                    index=0,
                ),
                "buffer_paths": [],
            },
            origin=origin,
        )
        assert record is None, bad_label
    good = helper.build_live_widget_record(
        "comm-1",
        data={"state": _slider_state(_model_module_version="2.1.0"), "buffer_paths": []},
        origin=origin,
    )
    assert good is not None
