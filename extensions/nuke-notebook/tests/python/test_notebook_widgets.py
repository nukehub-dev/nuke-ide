"""Tests for the bounded live ipywidgets transport.

Pure record/intent/runner tests run in the minimal pytest profile. Real-kernel
integration tests skip cleanly unless ``jupyter_client``, ``ipykernel`` and
``ipywidgets`` are importable in the interpreter running pytest.
"""

from __future__ import annotations

import asyncio
import json
import os
import queue
import subprocess
import sys
import threading
import time
import types
from collections import deque
from collections.abc import Callable
from pathlib import Path
from typing import Any

import notebook_helper as helper
import pytest


def _slider_state(
    *,
    model_name: str = "IntSliderModel",
    value: Any = 4,
    min_value: Any = 0,
    max_value: Any = 10,
    step: Any = 2,
    description: str = "Level",
) -> dict[str, Any]:
    return {
        "_model_module": helper.WIDGET_ALLOWED_MODULE,
        "_model_name": model_name,
        "_model_module_version": "2.0.0",
        "description": description,
        "disabled": False,
        "value": value,
        "min": min_value,
        "max": max_value,
        "step": step,
    }


def _open_message(
    comm_id: str = "comm-1",
    *,
    state: dict[str, Any] | None = None,
    msg_id: str = "exec-1",
    buffers: list[bytes] | None = None,
    buffer_paths: list[Any] | None = None,
    target_name: str = "jupyter.widget",
) -> dict[str, Any]:
    return {
        "msg_type": "comm_open",
        "parent_header": {"msg_id": msg_id},
        "content": {
            "comm_id": comm_id,
            "target_name": target_name,
            "data": {
                "state": _slider_state() if state is None else state,
                "buffer_paths": [] if buffer_paths is None else buffer_paths,
            },
        },
        "buffers": [] if buffers is None else buffers,
    }


def _message_update(comm_id: str, state: dict[str, Any], method: str = "update") -> dict[str, Any]:
    return {
        "msg_type": "comm_msg",
        "content": {
            "comm_id": comm_id,
            "data": {"method": method, "state": state, "buffer_paths": []},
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

    runner.kc = types.SimpleNamespace(shell_channel=shell, session=FakeSession())
    runner.km = types.SimpleNamespace(
        has_kernel=True,
        provisioner=types.SimpleNamespace(process=types.SimpleNamespace(poll=lambda: None)),
    )
    return runner, shell


def _open_widget(
    runner: helper.KernelRunner, comm_id: str = "comm-1", state: dict[str, Any] | None = None
) -> None:
    runner._active_execution = {"runId": "run-1", "cellHandle": 1, "msg_id": "exec-1"}
    runner._handle_widget_comm(_open_message(comm_id, state=state))
    runner._active_execution = None


# ---------------------------------------------------------------------------
# Pure record building and intent validation
# ---------------------------------------------------------------------------


def test_build_live_widget_records_for_all_allowlisted_models():
    origin = {"runId": "run-1", "cellHandle": 3}
    int_data = {
        "state": _slider_state(value=4, min_value=0, max_value=10, step=2),
        "buffer_paths": [],
    }
    int_record = helper.build_live_widget_record("comm-int", data=int_data, origin=origin)
    assert int_record is not None
    assert int_record | {} == {
        "commId": "comm-int",
        "modelId": "comm-int",
        "module": helper.WIDGET_ALLOWED_MODULE,
        "modelName": "IntSliderModel",
        "moduleVersion": "2.0.0",
        "description": "Level",
        "disabled": False,
        "revision": 1,
        "origin": origin,
        "kind": "slider",
        "numericKind": "integer",
        "value": 4,
        "min": 0,
        "max": 10,
        "step": 2,
    }

    float_record = helper.build_live_widget_record(
        "comm-float",
        data={
            "state": _slider_state(
                model_name="FloatSliderModel", value=0.5, min_value=0, max_value=1, step=0.1
            ),
            "buffer_paths": [],
        },
        origin=origin,
    )
    assert float_record is not None
    assert float_record["kind"] == "slider"
    assert float_record["numericKind"] == "float"
    assert float_record["value"] == 0.5
    assert isinstance(float_record["value"], float)

    checkbox_record = helper.build_live_widget_record(
        "comm-checkbox",
        data={
            "state": {
                "_model_module": helper.WIDGET_ALLOWED_MODULE,
                "_model_name": "CheckboxModel",
                "_model_module_version": "2.1.0",
                "description": "Enable",
                "disabled": True,
                "value": True,
            },
            "buffer_paths": [],
        },
        origin=origin,
    )
    assert checkbox_record is not None
    assert checkbox_record["kind"] == "checkbox"
    assert checkbox_record["value"] is True
    assert checkbox_record["disabled"] is True

    dropdown_record = helper.build_live_widget_record(
        "comm-dropdown",
        data={
            "state": {
                "_model_module": helper.WIDGET_ALLOWED_MODULE,
                "_model_name": "DropdownModel",
                "_model_module_version": "2.0.0",
                "description": "Material",
                "disabled": False,
                "_options_labels": ["Water", "Concrete"],
                "index": 1,
            },
            "buffer_paths": [],
        },
        origin=origin,
    )
    assert dropdown_record is not None
    assert dropdown_record["kind"] == "dropdown"
    assert dropdown_record["options"] == [
        {"label": "Water", "value": 0},
        {"label": "Concrete", "value": 1},
    ]
    assert dropdown_record["selectedIndex"] == 1
    assert dropdown_record["value"] == 1
    public_dropdown = helper.public_live_widget_state(dropdown_record)
    assert "_labels" not in public_dropdown
    assert public_dropdown["options"] == dropdown_record["options"]

    button_record = helper.build_live_widget_record(
        "comm-button",
        data={
            "state": {
                "_model_module": helper.WIDGET_ALLOWED_MODULE,
                "_model_name": "ButtonModel",
                "_model_module_version": "2.0.0",
                "description": "Run callback",
                "disabled": False,
            },
            "buffer_paths": [],
        },
        origin=origin,
    )
    assert button_record is not None
    assert button_record["kind"] == "button"
    assert button_record["description"] == "Run callback"


def test_build_live_widget_rejects_unsupported_modules_versions_names_and_buffers():
    origin = {"runId": "run-1", "cellHandle": 1}
    good = {"state": _slider_state(), "buffer_paths": []}
    assert helper.build_live_widget_record("x", data=good, origin=origin) is not None
    for bad_data in (
        None,
        [],
        {},
        {"state": None},
        {"state": [], "buffer_paths": []},
        {**good, "buffer_paths": [["x", 0]]},
    ):
        assert helper.build_live_widget_record("x", data=bad_data, origin=origin) is None
    for model_name in ("VBoxModel", "SliderStyleModel", "CustomSliderModel", None):
        state = {**_slider_state(), "_model_name": model_name}
        assert (
            helper.build_live_widget_record(
                "x", data={"state": state, "buffer_paths": []}, origin=origin
            )
            is None
        )
    for module in ("@jupyter-widgets/base", "user.custom", None):
        state = {**_slider_state(), "_model_module": module}
        assert (
            helper.build_live_widget_record(
                "x", data={"state": state, "buffer_paths": []}, origin=origin
            )
            is None
        )
    for version in ("1.9.0", "2", "", None, 2):
        state = {**_slider_state(), "_model_module_version": version}
        assert (
            helper.build_live_widget_record(
                "x", data={"state": state, "buffer_paths": []}, origin=origin
            )
            is None
        )
    for comm_id in ("", "c" * (helper.WIDGET_MAX_STRING + 1), "bad\u0000id"):
        assert helper.build_live_widget_record(comm_id, data=good, origin=origin) is None


def test_build_live_widget_bounds_invalid_and_oversized_traits():
    origin = {"runId": "run-1", "cellHandle": 1}

    def build(state: dict[str, Any]) -> dict[str, Any] | None:
        return helper.build_live_widget_record(
            "x", data={"state": state, "buffer_paths": []}, origin=origin
        )

    assert build(_slider_state(value=True)) is None
    assert build(_slider_state(value=4.5)) is None
    assert build(_slider_state(value=2**53)) is None
    assert build(_slider_state(min_value=10, max_value=0)) is None
    assert build(_slider_state(value=12)) is None
    assert build(_slider_state(value=-1)) is None
    assert build(_slider_state(step=0)) is None
    assert build(_slider_state(step=-1)) is None
    assert build(_slider_state(model_name="FloatSliderModel", value=float("nan"))) is None
    assert build(_slider_state(model_name="FloatSliderModel", value=float("inf"))) is None
    assert build(_slider_state(model_name="FloatSliderModel", value=True)) is None
    bad_description = _slider_state()
    bad_description["description"] = None
    assert build(bad_description) is None
    assert (
        build(_slider_state(description="x" * 500))["description"]
        == "x" * helper.WIDGET_MAX_DESCRIPTION
    )

    checkbox = {
        "_model_module": helper.WIDGET_ALLOWED_MODULE,
        "_model_name": "CheckboxModel",
        "_model_module_version": "2.0.0",
        "description": "C",
        "disabled": False,
        "value": "yes",
    }
    assert build(checkbox) is None

    dropdown = {
        "_model_module": helper.WIDGET_ALLOWED_MODULE,
        "_model_name": "DropdownModel",
        "_model_module_version": "2.0.0",
        "description": "D",
        "disabled": False,
        "_options_labels": ["A", "B"],
        "index": 0,
    }
    assert build({**dropdown, "_options_labels": []}) is None
    assert build({**dropdown, "_options_labels": ["A"] * (helper.WIDGET_MAX_CHOICES + 1)}) is None
    assert build({**dropdown, "_options_labels": ["A", ""]}) is None
    assert build({**dropdown, "_options_labels": ["A", True]}) is None
    assert build({**dropdown, "index": -1}) is None
    assert build({**dropdown, "index": 2}) is None
    assert build({**dropdown, "index": True}) is None
    assert build({**dropdown, "index": "0"}) is None
    long_label = build({**dropdown, "_options_labels": ["L" * 500]})
    assert long_label is not None
    assert len(long_label["options"][0]["label"]) == helper.WIDGET_MAX_OPTION_LABEL


def test_validate_live_widget_intent_for_all_controls():
    int_record = helper.build_live_widget_record(
        "int",
        data={"state": _slider_state(), "buffer_paths": []},
        origin={"runId": "r", "cellHandle": 1},
    )
    assert int_record is not None
    ok, data, reason = helper.validate_live_widget_intent(
        int_record, {"kind": "set-number", "value": 6}
    )
    assert (ok, reason) == (True, None)
    assert data == {"method": "update", "state": {"value": 6}, "buffer_paths": []}
    for bad_intent in (
        None,
        [],
        {"kind": "click"},
        {"kind": "set-number", "value": 5},
        {"kind": "set-number", "value": 4.0},
        {"kind": "set-number", "value": 12},
        {"kind": "set-number", "value": True},
        {"kind": "set-number", "value": float("nan")},
    ):
        assert helper.validate_live_widget_intent(int_record, bad_intent)[0] is False

    float_record = helper.build_live_widget_record(
        "float",
        data={
            "state": _slider_state(
                model_name="FloatSliderModel", value=0, min_value=0, max_value=1, step=0.1
            ),
            "buffer_paths": [],
        },
        origin={"runId": "r", "cellHandle": 1},
    )
    assert float_record is not None
    ok, data, _ = helper.validate_live_widget_intent(
        float_record, {"kind": "set-number", "value": 0.3}
    )
    assert ok and data is not None and data["state"]["value"] == 0.3
    assert (
        helper.validate_live_widget_intent(float_record, {"kind": "set-number", "value": 0.35})[0]
        is False
    )

    checkbox_record = helper.build_live_widget_record(
        "cb",
        data={
            "state": {
                "_model_module": helper.WIDGET_ALLOWED_MODULE,
                "_model_name": "CheckboxModel",
                "_model_module_version": "2.0.0",
                "description": "C",
                "disabled": False,
                "value": False,
            },
            "buffer_paths": [],
        },
        origin={"runId": "r", "cellHandle": 1},
    )
    assert checkbox_record is not None
    ok, data, _ = helper.validate_live_widget_intent(
        checkbox_record, {"kind": "set-boolean", "value": True}
    )
    assert ok and data is not None and data["state"] == {"value": True}
    assert (
        helper.validate_live_widget_intent(checkbox_record, {"kind": "set-boolean", "value": 1})[0]
        is False
    )

    dropdown_record = helper.build_live_widget_record(
        "dd",
        data={
            "state": {
                "_model_module": helper.WIDGET_ALLOWED_MODULE,
                "_model_name": "DropdownModel",
                "_model_module_version": "2.0.0",
                "description": "D",
                "disabled": False,
                "_options_labels": ["A", "B"],
                "index": 0,
            },
            "buffer_paths": [],
        },
        origin={"runId": "r", "cellHandle": 1},
    )
    assert dropdown_record is not None
    ok, data, _ = helper.validate_live_widget_intent(
        dropdown_record, {"kind": "select-option", "index": 1}
    )
    assert ok and data is not None and data["state"] == {"index": 1}
    for bad_index in (-1, 2, True, 1.0, "1"):
        assert (
            helper.validate_live_widget_intent(
                dropdown_record, {"kind": "select-option", "index": bad_index}
            )[0]
            is False
        )

    button_record = helper.build_live_widget_record(
        "btn",
        data={
            "state": {
                "_model_module": helper.WIDGET_ALLOWED_MODULE,
                "_model_name": "ButtonModel",
                "_model_module_version": "2.0.0",
                "description": "Go",
                "disabled": False,
            },
            "buffer_paths": [],
        },
        origin={"runId": "r", "cellHandle": 1},
    )
    assert button_record is not None
    ok, data, _ = helper.validate_live_widget_intent(button_record, {"kind": "click"})
    assert ok and data == {"method": "custom", "content": {"event": "click"}, "buffer_paths": []}
    assert (
        helper.validate_live_widget_intent(button_record, {"kind": "set-boolean", "value": True})[0]
        is False
    )


def test_widget_comm_open_requires_active_origin_and_rejects_buffers():
    emitted: list[dict[str, Any]] = []
    runner, _ = _runner_with_fake_kernel(emitted)

    # No active execution: comm_open is ignored.
    runner._handle_widget_comm(_open_message())
    assert emitted == []

    # Parent message mismatch is ignored.
    runner._active_execution = {"runId": "run-1", "cellHandle": 1, "msg_id": "other"}
    runner._handle_widget_comm(_open_message(msg_id="exec-1"))
    assert emitted == []

    # Matching parent opens and emits a bounded state event.
    runner._active_execution = {"runId": "run-1", "cellHandle": 1, "msg_id": "exec-1"}
    runner._handle_widget_comm(_open_message(msg_id="exec-1"))
    assert len(emitted) == 1
    assert emitted[0]["type"] == "widgetEvent"
    assert emitted[0]["action"] == "state"
    assert emitted[0]["model"]["origin"] == {"runId": "run-1", "cellHandle": 1}
    assert emitted[0]["model"]["revision"] == 1

    # Buffer payloads and non-widget targets are rejected.
    for frame in (
        _open_message("buffered", buffers=[b"payload"]),
        _open_message("buffered-paths", buffer_paths=[["value", 0]]),
        _open_message("wrong-target", target_name="other.widget"),
        _open_message("bad-state", state={"bad": True}),
    ):
        runner._handle_widget_comm(frame)
    assert len(emitted) == 1

    # comm_msg updates allowlisted traits and increments revision; invalid
    # updates and buffers are ignored without mutating state.
    runner._handle_widget_comm(_message_update("comm-1", {"value": 6, "disabled": True}))
    assert len(emitted) == 2
    assert emitted[1]["model"] | {} == {
        **emitted[0]["model"],
        "value": 6,
        "disabled": True,
        "revision": 2,
    }
    for frame in (
        _message_update("comm-1", {"value": 99}),
        _message_update("comm-1", {"value": 1.5}),
        _message_update("comm-1", {"value": "six"}),
        {
            "msg_type": "comm_msg",
            "content": {"comm_id": "comm-1", "data": {"method": "update", "state": {"value": 8}}},
            "buffers": [b"payload"],
        },
        _message_update("comm-1", {"value": 8}, method="request_state"),
    ):
        runner._handle_widget_comm(frame)
    assert len(emitted) == 2
    assert runner._widgets["comm-1"]["value"] == 6

    # comm_close removes the model and emits a closed event.
    runner._handle_widget_comm({"msg_type": "comm_close", "content": {"comm_id": "comm-1"}})
    assert emitted[-1] == {
        "type": "widgetEvent",
        "action": "closed",
        "commId": "comm-1",
        "modelId": "comm-1",
        "generation": 1,
    }
    assert "comm-1" not in runner._widgets


def test_widget_runtime_bounds_models_retained_bytes_and_message_size(monkeypatch):
    emitted: list[dict[str, Any]] = []
    runner, _ = _runner_with_fake_kernel(emitted)
    for index in range(helper.WIDGET_MAX_MODELS + 1):
        _open_widget(runner, f"comm-{index}")
    assert len(runner._widgets) == helper.WIDGET_MAX_MODELS
    assert len(emitted) == helper.WIDGET_MAX_MODELS
    assert f"comm-{helper.WIDGET_MAX_MODELS}" not in runner._widgets

    # Retained byte budget rejects a new model even under the model-count cap.
    monkeypatch.setattr(helper, "WIDGET_MAX_RETAINED_STATE_BYTES", 1500)
    emitted.clear()
    runner2, _ = _runner_with_fake_kernel(emitted)
    for index in range(10):
        _open_widget(runner2, f"small-{index}")
    retained = sum(
        len(json.dumps(helper.public_live_widget_state(record), ensure_ascii=False).encode("utf-8"))
        for record in runner2._widgets.values()
    )
    assert retained <= 1500
    assert 0 < len(runner2._widgets) < 10

    # Oversized wire frames are dropped before storing or emitting.
    monkeypatch.setattr(
        helper, "WIDGET_MAX_RETAINED_STATE_BYTES", helper.WIDGET_MAX_RETAINED_STATE_BYTES
    )
    monkeypatch.setattr(helper, "WIDGET_MAX_MESSAGE_BYTES", 100)
    emitted.clear()
    runner3, _ = _runner_with_fake_kernel(emitted)
    _open_widget(runner3, "too-large")
    assert emitted == []
    assert runner3._widgets == {}


def test_widget_comm_msg_dropdown_label_bounds_and_traits():
    emitted: list[dict[str, Any]] = []
    runner, _ = _runner_with_fake_kernel(emitted)
    dropdown_state = {
        "_model_module": helper.WIDGET_ALLOWED_MODULE,
        "_model_name": "DropdownModel",
        "_model_module_version": "2.0.0",
        "description": "D",
        "disabled": False,
        "_options_labels": ["A", "B", "C"],
        "index": 2,
    }
    runner._active_execution = {"runId": "run-1", "cellHandle": 1, "msg_id": "exec-1"}
    runner._handle_widget_comm(_open_message("dd", state=dropdown_state))
    assert len(emitted) == 1
    # Shrinking options below the current index without a valid index is rejected.
    runner._handle_widget_comm(_message_update("dd", {"_options_labels": ["A"]}))
    assert len(emitted) == 1
    assert runner._widgets["dd"]["selectedIndex"] == 2
    # Shrinking with a simultaneous valid index succeeds.
    runner._handle_widget_comm(_message_update("dd", {"_options_labels": ["A", "B"], "index": 0}))
    assert len(emitted) == 2
    assert emitted[-1]["model"]["selectedIndex"] == 0
    assert emitted[-1]["model"]["options"] == [
        {"label": "A", "value": 0},
        {"label": "B", "value": 1},
    ]
    assert emitted[-1]["model"]["revision"] == 2
    # Oversized labels are bounded, invalid traits ignored.
    runner._handle_widget_comm(_message_update("dd", {"_options_labels": ["L" * 300]}))
    assert emitted[-1]["model"]["options"][0]["label"] == "L" * helper.WIDGET_MAX_OPTION_LABEL
    runner._handle_widget_comm(_message_update("dd", {"index": 9}))
    assert emitted[-1]["model"]["selectedIndex"] == 0


def test_widget_update_rate_limit_generation_busy_and_invalid_intent(monkeypatch):
    emitted: list[dict[str, Any]] = []
    runner, shell = _runner_with_fake_kernel(emitted)
    _open_widget(runner)

    clock = {"now": 100.0}
    monkeypatch.setattr(helper, "time", types.SimpleNamespace(monotonic=lambda: clock["now"]))
    intent = {"kind": "set-number", "value": 6}

    async def scenario() -> None:
        ok, error = await runner.send_widget_update(1, "comm-1", "comm-1", intent)
        assert (ok, error) == (True, None)
        assert len(shell.sent) == 1
        assert shell.sent[0]["header"]["msg_type"] == "comm_msg"
        assert shell.sent[0]["content"] == {
            "comm_id": "comm-1",
            "data": {"method": "update", "state": {"value": 6}, "buffer_paths": []},
        }
        first_msg_id = shell.sent[0]["header"]["msg_id"]
        assert first_msg_id in runner._widget_pending_msg_ids

        # A competing valid action is rejected before the kernel idle message.
        ok, error = await runner.send_widget_update(1, "comm-1", "comm-1", intent)
        assert ok is False and error is not None and error["code"] == "busy"
        assert len(shell.sent) == 1

        # Invalid intent, unknown widget and mismatched model fail closed.
        for bad in (
            (1, "comm-1", "comm-1", {"kind": "set-number", "value": 5}),
            (1, "comm-1", "comm-1", {"kind": "click"}),
            (1, "missing", "missing", intent),
            (1, "comm-1", "other", intent),
        ):
            ok, error = await runner.send_widget_update(*bad)
            assert ok is False and error is not None
            assert error["code"] in ("unsupported", "staleDocument")
        assert len(shell.sent) == 1

        # Stale generation and busy states reject before sending.
        ok, error = await runner.send_widget_update(2, "comm-1", "comm-1", intent)
        assert ok is False and error is not None and error["code"] == "staleDocument"
        runner.active_cell = {"handle": 1}
        ok, error = await runner.send_widget_update(1, "comm-1", "comm-1", intent)
        assert ok is False and error is not None and error["code"] == "busy"
        runner.active_cell = None
        runner._execution_queue = object()  # type: ignore[assignment]
        ok, error = await runner.send_widget_update(1, "comm-1", "comm-1", intent)
        assert ok is False and error is not None and error["code"] == "busy"
        runner._execution_queue = None
        runner.pending_input = ("in-1", None)  # type: ignore[assignment]
        ok, error = await runner.send_widget_update(1, "comm-1", "comm-1", intent)
        assert ok is False and error is not None and error["code"] == "busy"
        runner.pending_input = None
        assert len(shell.sent) == 1

        # Kernel busy/idle status for the comm_msg drives helper activity events.
        runner._handle_widget_status(
            {
                "msg_type": "status",
                "content": {"execution_state": "busy"},
                "parent_header": {"msg_id": first_msg_id},
            }
        )
        assert emitted[-1] == {"type": "widgetActivity", "busy": True, "generation": 1}
        runner._handle_widget_status(
            {
                "msg_type": "status",
                "content": {"execution_state": "idle"},
                "parent_header": {"msg_id": first_msg_id},
            }
        )
        assert emitted[-1] == {"type": "widgetActivity", "busy": False, "generation": 1}
        assert runner._widget_pending_msg_ids == set()

        # Ten sends per second are accepted; the eleventh is rate-limited.
        for _ in range(helper.WIDGET_MAX_UPDATES_PER_SECOND - 1):
            ok, error = await runner.send_widget_update(1, "comm-1", "comm-1", intent)
            assert (ok, error) == (True, None)
            sent_msg_id = shell.sent[-1]["header"]["msg_id"]
            runner._handle_widget_status(
                {
                    "msg_type": "status",
                    "content": {"execution_state": "idle"},
                    "parent_header": {"msg_id": sent_msg_id},
                }
            )
        assert len(shell.sent) == helper.WIDGET_MAX_UPDATES_PER_SECOND
        ok, error = await runner.send_widget_update(1, "comm-1", "comm-1", intent)
        assert ok is False and error is not None and error["code"] == "busy"
        assert len(shell.sent) == helper.WIDGET_MAX_UPDATES_PER_SECOND
        clock["now"] += 1.01
        ok, error = await runner.send_widget_update(1, "comm-1", "comm-1", intent)
        assert (ok, error) == (True, None)
        assert len(shell.sent) == helper.WIDGET_MAX_UPDATES_PER_SECOND + 1

    asyncio.run(scenario())


def test_widget_callback_pending_blocks_variable_inspection() -> None:
    emitted: list[dict[str, Any]] = []
    runner, _ = _runner_with_fake_kernel(emitted)
    execute_calls: list[Any] = []

    def execute(*args: Any, **kwargs: Any) -> str:
        execute_calls.append((args, kwargs))
        return "msg"

    runner.kc.execute = execute
    runner._widget_pending_msg_ids.add("pending-widget-msg")
    for operation in (
        lambda: runner.inspect_variables(),
        lambda: runner.inspect_variable_detail("value"),
    ):
        with pytest.raises(helper.InspectVariablesError) as caught:
            asyncio.run(operation())
        assert caught.value.code == "busy"
        assert caught.value.retryable is True
        assert caught.value.terminal is False
    assert execute_calls == []

    runner._widget_pending_msg_ids.clear()
    runner._widget_activity_busy = True
    with pytest.raises(helper.InspectVariablesError) as activity_caught:
        asyncio.run(runner.inspect_variables())
    assert activity_caught.value.code == "busy"
    assert execute_calls == []


# ---------------------------------------------------------------------------
# Real kernel integration (skipped cleanly without jupyter/ipywidgets)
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

    def drain(self) -> list[dict[str, Any]]:
        drained: list[dict[str, Any]] = []
        while True:
            try:
                drained.append(self.frames.get_nowait())
            except queue.Empty:
                return drained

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


def _require_widget_kernel_runtime() -> None:
    pytest.importorskip("jupyter_client")
    pytest.importorskip("ipykernel")
    pytest.importorskip("ipywidgets")
    isolated = subprocess.run(
        [
            sys.executable,
            "-I",
            "-c",
            "import jupyter_client, ipykernel, ipywidgets",
        ],
        capture_output=True,
        text=True,
        timeout=30,
    )
    if isolated.returncode != 0:
        pytest.skip(
            "The helper launches with python -I, which cannot import the widget kernel runtime packages in this interpreter."
        )


def _send_batch(
    client: _HelperProcess, run_id: str, handle: int, source: str
) -> list[dict[str, Any]]:
    client.send(
        {
            "type": "executeBatch",
            "runId": run_id,
            "generation": 1,
            "stopOnError": True,
            "cells": [
                {
                    "cellHandle": handle,
                    "sourceVersion": 1,
                    "source": source,
                    "language": "python",
                }
            ],
        }
    )
    return client.collect_until(lambda frame: frame.get("type") == "batchFinished", timeout=30.0)


def _widget_update(
    client: _HelperProcess,
    request_id: str,
    comm_id: str,
    intent: dict[str, Any],
    model_id: str | None = None,
    wait_idle: bool = True,
) -> dict[str, Any]:
    client.send(
        {
            "type": "widgetUpdate",
            "requestId": request_id,
            "schemaVersion": helper.WIDGET_PROTOCOL_VERSION,
            "generation": 1,
            "commId": comm_id,
            "modelId": model_id or comm_id,
            "intent": intent,
        }
    )
    frames = client.collect_until(
        lambda frame: frame.get("type") == "result" and frame.get("requestId") == request_id,
        timeout=10.0,
    )
    result = frames[-1]
    if wait_idle and result.get("ok") is True:
        if not any(
            frame.get("type") == "widgetActivity" and frame.get("busy") is False for frame in frames
        ):
            frames += client.collect_until(
                lambda frame: frame.get("type") == "widgetActivity" and frame.get("busy") is False,
                timeout=10.0,
            )
    return {"result": result, "frames": frames}


def _wait_for_widget_event(
    client: _HelperProcess, predicate: Callable[[dict[str, Any]], bool], timeout: float = 15.0
) -> dict[str, Any] | None:
    collected = client.collect_until(
        lambda frame: (
            frame.get("type") == "widgetEvent"
            and isinstance(frame.get("model"), dict)
            and predicate(frame)
        ),
        timeout=timeout,
    )
    return collected[-1]


def test_real_widgets_flow_opt_in_updates_callbacks_busy_and_python_originated_updates(
    tmp_path: Path,
):
    _require_widget_kernel_runtime()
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
        assert ready.get("widgetProtocol") == helper.WIDGET_PROTOCOL_VERSION
        # Startup must not execute user cells or send any widget update.
        time.sleep(0.2)
        assert client.drain() == []

        widget_source = (
            "import ipywidgets as widgets\n"
            "from IPython.display import display\n"
            "log = {'int': 0, 'float': 0, 'checkbox': 0, 'dropdown': 0, 'button': 0}\n"
            "seen = {}\n"
            "int_slider = widgets.IntSlider(value=2, min=0, max=10, step=2, description='Int Level')\n"
            "float_slider = widgets.FloatSlider(value=0.5, min=0, max=1, step=0.1, description='Float Level')\n"
            "checkbox = widgets.Checkbox(value=False, description='Enable')\n"
            "dropdown = widgets.Dropdown(options=[('Water', 'water'), ('Concrete', 'concrete')], "
            "value='concrete', description='Material')\n"
            "button = widgets.Button(description='Run callback')\n"
            "def on_int(change):\n"
            "    log['int'] += 1\n"
            "    seen['int'] = change['new']\n"
            "def on_float(change):\n"
            "    log['float'] += 1\n"
            "    seen['float'] = change['new']\n"
            "def on_checkbox(change):\n"
            "    log['checkbox'] += 1\n"
            "    seen['checkbox'] = change['new']\n"
            "def on_dropdown(change):\n"
            "    log['dropdown'] += 1\n"
            "    seen['dropdown'] = change['new']\n"
            "def on_button(_):\n"
            "    log['button'] += 1\n"
            "int_slider.observe(on_int, names='value')\n"
            "float_slider.observe(on_float, names='value')\n"
            "checkbox.observe(on_checkbox, names='value')\n"
            "dropdown.observe(on_dropdown, names='value')\n"
            "button.on_click(on_button)\n"
            "display(int_slider, float_slider, checkbox, dropdown, button)\n"
        )
        frames = _send_batch(client, "run-1", 1, widget_source)
        assert frames[-1]["status"] == "ok", frames[-1]
        widget_events = [frame for frame in frames if frame.get("type") == "widgetEvent"]
        models_by_name: dict[str, dict[str, Any]] = {}
        for frame in widget_events:
            if frame.get("action") == "state":
                model = frame["model"]
                models_by_name[model["modelName"]] = model
        assert set(models_by_name) == {
            "IntSliderModel",
            "FloatSliderModel",
            "CheckboxModel",
            "DropdownModel",
            "ButtonModel",
        }
        for model in models_by_name.values():
            assert model["origin"] == {"runId": "run-1", "cellHandle": 1}
            assert model["revision"] == 1
        assert models_by_name["IntSliderModel"]["value"] == 2
        assert models_by_name["FloatSliderModel"]["value"] == 0.5
        assert models_by_name["CheckboxModel"]["value"] is False
        assert models_by_name["DropdownModel"]["selectedIndex"] == 1
        assert models_by_name["DropdownModel"]["options"] == [
            {"label": "Water", "value": 0},
            {"label": "Concrete", "value": 1},
        ]
        int_id = models_by_name["IntSliderModel"]["commId"]
        float_id = models_by_name["FloatSliderModel"]["commId"]
        checkbox_id = models_by_name["CheckboxModel"]["commId"]
        dropdown_id = models_by_name["DropdownModel"]["commId"]
        button_id = models_by_name["ButtonModel"]["commId"]

        # Invalid intents fail closed without sending a comm message.
        invalid = _widget_update(client, "invalid-1", int_id, {"kind": "set-number", "value": 5})
        assert invalid["result"]["ok"] is False
        assert invalid["result"]["error"]["code"] == "unsupported"
        invalid_click = _widget_update(client, "invalid-2", int_id, {"kind": "click"})
        assert invalid_click["result"]["ok"] is False

        def state_event(
            update: dict[str, Any], predicate: Callable[[dict[str, Any]], bool]
        ) -> dict[str, Any] | None:
            for frame in update["frames"]:
                if (
                    frame.get("type") == "widgetEvent"
                    and frame.get("action") == "state"
                    and isinstance(frame.get("model"), dict)
                    and predicate(frame)
                ):
                    return frame
            return None

        int_update = _widget_update(
            client, "update-int", int_id, {"kind": "set-number", "value": 6}
        )
        assert int_update["result"]["ok"] is True
        int_event = state_event(
            int_update,
            lambda frame: (
                frame["model"]["commId"] == int_id
                and frame["model"]["value"] == 6
                and frame["model"]["revision"] >= 2
            ),
        )
        assert int_event is not None
        assert int_event["model"]["value"] == 6
        assert int_event["generation"] == 1
        assert any(
            frame.get("type") == "widgetActivity" and frame.get("busy") is False
            for frame in int_update["frames"]
        )

        checkbox_update = _widget_update(
            client, "update-checkbox", checkbox_id, {"kind": "set-boolean", "value": True}
        )
        assert checkbox_update["result"]["ok"] is True
        checkbox_event = state_event(
            checkbox_update,
            lambda frame: (
                frame["model"]["commId"] == checkbox_id
                and frame["model"]["value"] is True
                and frame["model"]["revision"] >= 2
            ),
        )
        assert checkbox_event is not None

        dropdown_update = _widget_update(
            client, "update-dropdown", dropdown_id, {"kind": "select-option", "index": 0}
        )
        assert dropdown_update["result"]["ok"] is True
        dropdown_event = state_event(
            dropdown_update,
            lambda frame: (
                frame["model"]["commId"] == dropdown_id
                and frame["model"]["selectedIndex"] == 0
                and frame["model"]["value"] == 0
                and frame["model"]["revision"] >= 2
            ),
        )
        assert dropdown_event is not None

        float_update = _widget_update(
            client, "update-float", float_id, {"kind": "set-number", "value": 0.7}
        )
        assert float_update["result"]["ok"] is True
        float_event = state_event(
            float_update,
            lambda frame: (
                frame["model"]["commId"] == float_id
                and frame["model"]["value"] == pytest.approx(0.7)
                and frame["model"]["revision"] >= 2
            ),
        )
        assert float_event is not None

        button_update = _widget_update(client, "click-button", button_id, {"kind": "click"})
        assert button_update["result"]["ok"] is True

        # The verification cell runs after all queued comm messages, so each
        # callback must have fired exactly once with the updated value.
        verify_frames = _send_batch(
            client,
            "run-verify",
            2,
            (
                "assert log == {'int': 1, 'float': 1, 'checkbox': 1, 'dropdown': 1, 'button': 1}, log\n"
                "assert seen['int'] == 6, seen\n"
                "assert abs(seen['float'] - 0.7) < 1e-9, seen\n"
                "assert seen['checkbox'] is True, seen\n"
                "assert seen['dropdown'] == 'water', seen\n"
                "assert int_slider.value == 6 and checkbox.value is True, (int_slider.value, checkbox.value)\n"
                "assert dropdown.value == 'water', dropdown.value\n"
                "print('widget-verified')\n"
            ),
        )
        assert verify_frames[-1]["status"] == "ok", verify_frames

        # Python-originated trait changes emit state echoes the UI can display.
        python_frames = _send_batch(
            client,
            "run-python",
            3,
            ("int_slider.value = 8\ncheckbox.value = False\ndropdown.index = 1\n"),
        )
        assert python_frames[-1]["status"] == "ok", python_frames
        python_events = [
            frame
            for frame in python_frames
            if frame.get("type") == "widgetEvent"
            and frame.get("action") == "state"
            and frame.get("model", {}).get("origin", {}).get("runId") == "run-1"
        ]
        revised = {frame["model"]["commId"]: frame["model"] for frame in python_events}
        assert revised[int_id]["value"] == 8
        assert revised[checkbox_id]["value"] is False
        assert revised[dropdown_id]["selectedIndex"] == 1
        assert revised[int_id]["revision"] > int_event["model"]["revision"]

        # While a cell is running, widget updates are rejected as busy.
        client.send(
            {
                "type": "executeBatch",
                "runId": "run-busy",
                "generation": 1,
                "stopOnError": True,
                "cells": [
                    {
                        "cellHandle": 4,
                        "sourceVersion": 1,
                        "source": "import time\ntime.sleep(0.8)\nprint('busy-done')\n",
                        "language": "python",
                    }
                ],
            }
        )
        busy_frames = client.collect_until(
            lambda frame: frame.get("type") == "executionInput" and frame.get("runId") == "run-busy"
        )
        client.send(
            {
                "type": "widgetUpdate",
                "requestId": "busy-update",
                "schemaVersion": helper.WIDGET_PROTOCOL_VERSION,
                "generation": 1,
                "commId": int_id,
                "modelId": int_id,
                "intent": {"kind": "set-number", "value": 10},
            }
        )
        busy_collected = client.collect_until(
            lambda frame: frame.get("type") == "result" and frame.get("requestId") == "busy-update",
            timeout=10.0,
        )
        busy_result = busy_collected[-1]
        assert busy_result["ok"] is False
        assert busy_result["error"]["code"] == "busy"
        rest = client.collect_until(
            lambda frame: frame.get("type") == "batchFinished" and frame.get("runId") == "run-busy",
            timeout=15.0,
        )
        assert rest[-1]["status"] == "ok"
        # The rejected update never reached the kernel.
        busy_widget_events = [
            frame
            for frame in busy_frames + busy_collected + rest
            if frame.get("type") == "widgetEvent" and frame.get("model", {}).get("commId") == int_id
        ]
        assert busy_widget_events == []

        # Unsupported comm_open models from the kernel are never emitted.
        # Displaying a VBox and a custom-module slider opens comms that are
        # outside the closed allowlist.
        unsupported_source = (
            "from traitlets import Unicode\n"
            "import ipywidgets as widgets\n"
            "from IPython.display import display\n"
            "class CustomSlider(widgets.IntSlider):\n"
            "    _model_module = Unicode('user.custom', sync=True).tag(sync=True)\n"
            "    _model_name = Unicode('CustomSliderModel', sync=True).tag(sync=True)\n"
            "custom_slider = CustomSlider(value=1, description='Custom')\n"
            "display(widgets.VBox([widgets.Label('hello')]), custom_slider)\n"
        )
        unsupported_frames = _send_batch(client, "run-unsupported", 5, unsupported_source)
        assert unsupported_frames[-1]["status"] == "ok", unsupported_frames
        unsupported_events = [
            frame
            for frame in unsupported_frames
            if frame.get("type") == "widgetEvent" and frame.get("action") == "state"
        ]
        for frame in unsupported_events:
            assert frame["model"]["modelName"] not in (
                "VBoxModel",
                "LabelModel",
                "CustomSliderModel",
            )
            assert frame["model"]["module"] == helper.WIDGET_ALLOWED_MODULE


def test_real_slow_widget_callback_rejects_second_click_until_idle(tmp_path: Path) -> None:
    _require_widget_kernel_runtime()
    cwd = tmp_path / "notebook-work-concurrency"
    cwd.mkdir()
    runtime_root = tmp_path / "runtime-concurrency"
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
        assert client.recv()["type"] == "ready"
        source = (
            "import time\n"
            "import ipywidgets as widgets\n"
            "from IPython.display import display\n"
            "hits = []\n"
            "hooks_after_callback = 0\n"
            "callback_finished = False\n"
            "def _post_execute_hook():\n"
            "    global hooks_after_callback\n"
            "    if callback_finished:\n"
            "        hooks_after_callback += 1\n"
            "get_ipython().events.register('post_execute', _post_execute_hook)\n"
            "button = widgets.Button(description='Slow callback')\n"
            "def on_click(_):\n"
            "    global callback_finished\n"
            "    hits.append(1)\n"
            "    time.sleep(2.2)\n"
            "    callback_finished = True\n"
            "button.on_click(on_click)\n"
            "display(button)\n"
        )
        frames = _send_batch(client, "run-slow-setup", 1, source)
        assert frames[-1]["status"] == "ok", frames[-1]
        states = [
            frame
            for frame in frames
            if frame.get("type") == "widgetEvent"
            and frame.get("action") == "state"
            and frame.get("model", {}).get("modelName") == "ButtonModel"
        ]
        assert len(states) == 1
        comm_id = states[0]["model"]["commId"]

        first = _widget_update(client, "click-1", comm_id, {"kind": "click"}, wait_idle=False)
        assert first["result"]["ok"] is True, first
        # The callback is still sleeping; a competing click must fail closed.
        second = _widget_update(client, "click-2", comm_id, {"kind": "click"}, wait_idle=False)
        assert second["result"]["ok"] is False, second
        assert second["result"]["error"]["code"] == "busy"
        # Variable inspection must also fail immediately while the widget callback
        # is busy instead of timing out and leaving a queued silent execute that
        # runs later (and triggers Python execution hooks).
        inspect_started = time.monotonic()
        client.send(
            {
                "type": "inspectVariables",
                "requestId": "inspect-during-widget",
                "generation": 1,
                "schemaVersion": 1,
            }
        )
        inspect_frames = client.collect_until(
            lambda frame: (
                frame.get("type") == "result" and frame.get("requestId") == "inspect-during-widget"
            ),
            timeout=10.0,
        )
        inspect_result = inspect_frames[-1]
        assert time.monotonic() - inspect_started < 1.5
        assert inspect_result["ok"] is False, inspect_result
        assert inspect_result["error"]["code"] == "busy"

        # Wait for the busy callback to complete and clear the helper gate.
        idle_frames = client.collect_until(
            lambda frame: frame.get("type") == "widgetActivity" and frame.get("busy") is False,
            timeout=10.0,
        )
        # The busy notification can arrive while the competing click and
        # inspection requests are in flight, so inspect every captured window.
        activity_frames = first["frames"] + second["frames"] + inspect_frames + idle_frames
        assert any(
            frame.get("type") == "widgetActivity" and frame.get("busy") is True
            for frame in activity_frames
        )
        verify = _send_batch(
            client,
            "run-slow-verify",
            2,
            "assert hits == [1], hits\nprint('slow-widget-verified')\n",
        )
        assert verify[-1]["status"] == "ok", verify
        hooks = _send_batch(
            client,
            "run-slow-hooks",
            3,
            "print('HOOKS_AFTER_CALLBACK', hooks_after_callback)\n",
        )
        hook_text = "".join(
            item["data"]
            for frame in hooks
            if frame.get("type") == "output"
            for item in frame["output"]["items"]
            if item["mime"] == helper.STDOUT_MIME
        )
        # After the callback: its own comm_msg post_execute hook plus the verification
        # cell hook = 2. A queued/timed-out inspection execute would have run another
        # hook and made this 3.
        assert "HOOKS_AFTER_CALLBACK 2" in hook_text, hook_text
