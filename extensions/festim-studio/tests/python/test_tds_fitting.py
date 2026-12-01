#!/usr/bin/env python3
# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
"""Unit tests for the derivative-free TDS fitting engine."""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import numpy as np
import pytest

_SERVICE_DIR = Path(__file__).parent.parent.parent / "python"
sys.path.insert(0, str(_SERVICE_DIR))

import tds_fitting  # noqa: E402


def _state() -> dict:
    return {
        "metadata": {"name": "fit fixture"},
        "materials": [{"id": 1, "name": "W", "d0": 1e-7, "eD": 0.39, "kS0": 1e22, "eKS": 1.0}],
        "implicitSpecies": [{"id": 4, "name": "empty", "n": 1e25}],
        "reactions": [
            {
                "id": 1,
                "kind": "arrhenius",
                "k0": 1e-3,
                "eK": 0.39,
                "p0": 1e13,
                "eP": 0.87,
            }
        ],
        "traps": [{"id": 2, "k0": 1e-3, "eK": 0.4, "p0": 1e12, "eP": 0.8, "n": 1e25}],
        "boundaryConditions": [{"id": 1, "kind": "fixed-concentration", "value": 0}],
        "sources": [{"id": 1, "kind": "particle", "value": 1e15}],
        "temperature": [{"id": 1, "kind": "constant", "value": 600}],
    }


def test_read_parameter_allow_list_and_numeric_gate():
    state = _state()
    assert tds_fitting.read_parameter(state, "materials.1.d0") == pytest.approx(1e-7)
    assert tds_fitting.read_parameter(state, "implicitSpecies.4.n") == pytest.approx(1e25)
    assert tds_fitting.read_parameter(state, "reactions.1.eP") == pytest.approx(0.87)
    assert tds_fitting.read_parameter(state, "traps.2.n") == pytest.approx(1e25)
    assert tds_fitting.read_parameter(state, "boundaryConditions.1.value") == pytest.approx(0)
    assert tds_fitting.read_parameter(state, "sources.1.value") == pytest.approx(1e15)
    assert tds_fitting.read_parameter(state, "temperature.1.value") == pytest.approx(600)


@pytest.mark.parametrize(
    "path",
    [
        "materials.1.thermalConductivity",
        "reactions.1.forwardRate",
        "sources.1.implantation",
        "temperature.1.expr",
        "mesh.1.x",
        "materials.missing.d0",
    ],
)
def test_read_parameter_rejects_unsupported_or_missing_paths(path):
    state = _state()
    if path == "mesh.1.x":
        state["mesh"] = [{"id": 1, "x": 0}]
    with pytest.raises(tds_fitting.FitError):
        tds_fitting.read_parameter(state, path)


def test_read_parameter_rejects_callable_values():
    state = _state()
    state["sources"][0]["value"] = {"kind": "callable", "args": ["x", "t"], "expr": "x"}
    with pytest.raises(tds_fitting.FitError, match="callable"):
        tds_fitting.read_parameter(state, "sources.1.value")


def test_apply_parameters_mutates_only_the_copy():
    state = _state()
    copied = json.loads(json.dumps(state))
    tds_fitting.apply_parameters(copied, {"materials.1.d0": 2e-7, "reactions.1.eP": 1.1})
    assert copied["materials"][0]["d0"] == pytest.approx(2e-7)
    assert copied["reactions"][0]["eP"] == pytest.approx(1.1)
    assert state["materials"][0]["d0"] == pytest.approx(1e-7)
    assert state["reactions"][0]["eP"] == pytest.approx(0.87)


def test_validate_parameter_requests_rejects_bad_bounds_and_domain():
    state = _state()
    base = {"path": "reactions.1.eP", "initial": 0.9, "min": 0.8, "max": 1.1, "fit": True}
    normalized = tds_fitting.validate_parameter_requests(state, [base])
    assert normalized[0]["current"] == pytest.approx(0.87)

    with pytest.raises(tds_fitting.FitError, match="min <= initial <= max"):
        tds_fitting.validate_parameter_requests(state, [{**base, "initial": 1.2}])
    with pytest.raises(tds_fitting.FitError, match="domain"):
        tds_fitting.validate_parameter_requests(
            state,
            [{**base, "path": "reactions.1.eP", "initial": 8, "min": 7, "max": 9}],
        )
    with pytest.raises(tds_fitting.FitError, match="at least one"):
        tds_fitting.validate_parameter_requests(state, [{**base, "fit": False}])
    with pytest.raises(tds_fitting.FitError, match="finite"):
        tds_fitting.validate_parameter_requests(state, [{**base, "initial": math.inf}])
    with pytest.raises(tds_fitting.FitError, match="min < max"):
        tds_fitting.validate_parameter_requests(
            state, [{**base, "initial": 5, "min": 5, "max": 5, "path": "materials.1.eD"}]
        )


def test_portable_report_text_strips_absolute_paths():
    text = "failed in /tmp/nuke-festim-fit-eval-abc/model.py and C:\\work\\case\\model.py"
    portable = tds_fitting._portable_report_text(text)
    assert "/tmp/" not in portable
    assert "C:\\" not in portable
    assert "<path>" in portable


def test_parse_measured_csv_accepts_comma_and_semicolon_with_weights():
    comma = "t,flux,weight\n0,1,1\n1,2,2\n2,4,1\n"
    parsed = tds_fitting.parse_measured_csv(comma, "time")
    assert parsed["x"].tolist() == [0, 1, 2]
    assert parsed["value"].tolist() == [1, 2, 4]
    assert parsed["weights"].tolist() == [1, 2, 1]

    semicolon = "0;1\n1;2\n2;3\n"
    parsed = tds_fitting.parse_measured_csv(semicolon, "time")
    assert parsed["value"].tolist() == [1, 2, 3]
    assert parsed["weights"].tolist() == [1, 1, 1]


@pytest.mark.parametrize(
    ("text", "message"),
    [
        ("t,v\n0,1\n0,2\n", "strictly increase"),
        ("t,v\n0,1\n1,nan\n", "non-finite"),
        ("t,v\n0,1\n1,two\n", "non-numeric"),
        ("t,v,w\n0,1,-1\n1,2,1\n", "positive"),
        ("t,v\n", "at least two"),
    ],
)
def test_parse_measured_csv_rejects_invalid_series(text, message):
    with pytest.raises(tds_fitting.FitError, match=message):
        tds_fitting.parse_measured_csv(text, "time")


def test_parse_export_csv_selects_named_column():
    csv_text = "t(s),left,right\n0,1,10\n1,2,20\n"
    parsed = tds_fitting.parse_export_csv(csv_text, "right")
    assert parsed["value"].tolist() == [10, 20]
    parsed = tds_fitting.parse_export_csv(csv_text)
    assert parsed["value"].tolist() == [1, 2]
    with pytest.raises(tds_fitting.FitError, match="no 'missing'"):
        tds_fitting.parse_export_csv(csv_text, "missing")


def test_compare_time_window_and_weighted_rmse():
    model = {"x": np.array([0.0, 1.0, 2.0, 3.0]), "value": np.array([0.0, 1.0, 2.0, 3.0])}
    measured = {
        "x": np.array([0.0, 1.0, 2.0, 3.0]),
        "value": np.array([0.0, 1.0, 4.0, 3.0]),
        "weights": np.ones(4),
    }
    result = tds_fitting.compare_time(model, measured, "rmse")
    assert result["objective"] == pytest.approx(math.sqrt(4 / 4))
    windowed = tds_fitting.compare_time(model, measured, "mae", {"min": 1.5, "max": 3.0})
    assert windowed["objective"] == pytest.approx(1.0)
    assert [point["x"] for point in windowed["points"]] == [2.0, 3.0]
    assert result["xLabel"] == "t (s)"


def test_compare_temperature_uses_model_ramp_and_interpolates_measured():
    state = _state()
    state["temperature"] = [{"id": 1, "kind": "expression", "args": ["t"], "expr": "300 + 10 * t"}]
    model = {"x": np.array([0.0, 1.0, 2.0]), "value": np.array([0.0, 10.0, 20.0])}
    measured = {
        "x": np.array([300.0, 310.0, 320.0]),
        "value": np.array([0.0, 10.0, 20.0]),
        "weights": np.ones(3),
    }
    result = tds_fitting.compare_temperature(model, measured, "rmse", state=state)
    assert result["objective"] == pytest.approx(0.0, abs=1e-9)
    assert result["xLabel"] == "T (K)"
    assert [point["x"] for point in result["curve"]] == [300.0, 310.0, 320.0]


def test_compare_temperature_refuses_heat_handoff():
    state = _state()
    state["temperature"] = [{"id": 1, "kind": "heat-handoff", "heatProblemId": 1}]
    with pytest.raises(tds_fitting.FitLimitation, match="Heat-handoff") as caught:
        tds_fitting.evaluate_temperature(state, [0.0, 1.0])
    assert caught.value.code == "heat-handoff-temperature"


def test_fit_case_refuses_heat_handoff_before_running_scipy():
    state = _state()
    state["temperature"] = [{"id": 1, "kind": "heat-handoff", "heatProblemId": 1}]
    result = tds_fitting.fit_case(
        {
            "state": state,
            "targetFilename": "flux.csv",
            "measuredCsv": "t,v\n0,1\n1,1\n",
            "mode": "time",
            "parameters": [
                {"path": "materials.1.d0", "initial": 1e-7, "min": 1e-7, "max": 2e-7, "fit": True}
            ],
        }
    )
    assert result["success"] is False
    assert result["limitation"] == "heat-handoff-temperature"
    assert "heat-handoff" in result["error"].lower()


def test_minimize_objective_quadratic():
    pytest.importorskip("scipy")
    if not tds_fitting.HAS_SCIPY:
        pytest.skip("scipy is unavailable in this environment")
    target = np.array([1.5, -2.0])

    def quadratic(values):
        return float(np.sum((values - target) ** 2))

    result = tds_fitting.minimize_objective(
        quadratic,
        [0.0, 0.0],
        [-10.0, -10.0],
        [10.0, 10.0],
        max_evaluations=300,
        fatol=1e-12,
        xatol=1e-8,
    )
    assert result["success"] is True
    assert np.allclose(result["x"], target, atol=1e-3)
    assert result["fun"] < 1e-6


def test_fit_case_reports_missing_scipy_without_crashing(monkeypatch):
    monkeypatch.setattr(tds_fitting, "HAS_SCIPY", False)
    monkeypatch.setattr(tds_fitting, "minimize", None)
    result = tds_fitting.fit_case(
        {
            "state": _state(),
            "targetFilename": "flux.csv",
            "measuredCsv": "t,v\n0,1\n1,1\n",
            "mode": "time",
            "parameters": [
                {"path": "materials.1.d0", "initial": 1e-7, "min": 1e-7, "max": 3e-7, "fit": True}
            ],
        }
    )
    assert result["success"] is False
    assert result["limitation"] == "missing-scipy"
    assert "scipy" in result["error"].lower()


def _toy_runner(state: dict, workdir: Path) -> None:
    d0 = float(state["materials"][0]["d0"])
    e_p = float(state["reactions"][0]["eP"])
    error = 1.0 + ((d0 - 2e-7) / 1e-7) ** 2 + (e_p - 1.1) ** 2
    rows = ["t,flux"] + [f"{time},{error}" for time in range(6)]
    (workdir / "flux.csv").write_text("\n".join(rows) + "\n", encoding="utf-8")


def _fit_request(output: Path, **overrides):
    request = {
        "state": _state(),
        "outputDirectory": str(output),
        "targetFilename": "flux.csv",
        "measuredCsv": "t,flux\n0,1\n1,1\n2,1\n3,1\n4,1\n5,1\n",
        "mode": "time",
        "objective": "rmse",
        "maxEvaluations": 80,
        "parameters": [
            {"path": "materials.1.d0", "initial": 1.5e-7, "min": 1e-7, "max": 3e-7, "fit": True},
            {"path": "reactions.1.eP", "initial": 0.85, "min": 0.8, "max": 1.4, "fit": True},
        ],
    }
    request.update(overrides)
    return request


def test_fit_case_toy_runner_recovers_parameters(tmp_path):
    pytest.importorskip("scipy")
    if not tds_fitting.HAS_SCIPY:
        pytest.skip("scipy is unavailable in this environment")
    progress = []
    result = tds_fitting.fit_case(
        _fit_request(tmp_path),
        runner=_toy_runner,
        progress_callback=progress.append,
    )
    assert result["success"] is True, result
    assert result["bestObjective"] < 0.05
    values = {row["path"]: row["best"] for row in result["parameters"]}
    assert values["materials.1.d0"] == pytest.approx(2e-7, rel=0.05)
    assert values["reactions.1.eP"] == pytest.approx(1.1, abs=0.03)
    assert len(result["history"]) > 2
    assert result["initialObjective"] > result["bestObjective"]
    assert result["measuredCurve"] and result["initialCurve"] and result["bestCurve"]
    artifacts = result["artifacts"]
    assert Path(artifacts["bestCsv"]).is_file()
    assert Path(artifacts["historyJson"]).is_file()
    assert "| materials.1.d0 |" in result["report"]
    assert str(tmp_path) not in result["report"]
    assert progress and progress[-1]["status"] == result["status"]


def test_fit_case_cancel_keeps_partial_history(tmp_path):
    pytest.importorskip("scipy")
    if not tds_fitting.HAS_SCIPY:
        pytest.skip("scipy is unavailable in this environment")
    calls = {"count": 0}

    def cancel():
        calls["count"] += 1
        return calls["count"] >= 3

    result = tds_fitting.fit_case(
        _fit_request(tmp_path),
        runner=_toy_runner,
        cancel_check=cancel,
    )
    assert result["success"] is False
    assert result["status"] == "cancelled"
    assert result["history"]
    assert Path(result["artifactDirectory"]).is_dir()


def test_fit_case_wall_clock_timeout_returns_budget_status(tmp_path):
    pytest.importorskip("scipy")
    if not tds_fitting.HAS_SCIPY:
        pytest.skip("scipy is unavailable in this environment")
    result = tds_fitting.fit_case(
        _fit_request(tmp_path, maxSeconds=1e-9),
        runner=_toy_runner,
    )
    assert result["success"] is False
    assert result["status"] == "budget-exceeded"
    assert "time budget" in result["error"].lower()
    assert Path(result["artifactDirectory"]).is_dir()


def test_fit_case_evaluation_budget_returns_budget_status(tmp_path):
    pytest.importorskip("scipy")
    if not tds_fitting.HAS_SCIPY:
        pytest.skip("scipy is unavailable in this environment")
    result = tds_fitting.fit_case(
        _fit_request(tmp_path, maxEvaluations=2),
        runner=_toy_runner,
    )
    assert result["status"] == "budget-exceeded"
    assert result["history"]
    # scipy's maxfev stop still ends with a usable best-so-far result; our own
    # hard budget stop returns success false with an explanatory error.
    if result["success"]:
        assert result["bestObjective"] is not None
    else:
        assert "budget" in result["error"].lower()
