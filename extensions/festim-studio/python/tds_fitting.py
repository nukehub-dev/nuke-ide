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
"""Derivative-free fitting for FESTIM cases.

The service fits a curated, numeric subset of a case state to a measured
thermal-desorption-style series. Each evaluation deep-copies the state, applies
the current parameter values, generates the standalone model through
``festim_service.generate_model_py``, executes it in a fresh temporary
directory, and compares the selected export CSV with the measured curve.

Optimization uses ``scipy.optimize.minimize(method="Nelder-Mead")`` on
normalized [0, 1] coordinates so parameter magnitudes (``1e-7`` diffusion
pre-exponentials and ``1e25`` trap densities) share one simplex scale. scipy is
an optional dependency: the module stays importable without it and returns a
structured ``missing-scipy`` error instead of crashing.

Progress is emitted as JSON lines tagged ``"type": "fit-progress"`` on stdout;
the Node backend parses them and forwards the latest record to the Results UI.
The final result is one JSON object tagged ``"type": "fit-result"``. Model
stdout/stderr is redirected per evaluation so solver chatter never corrupts
the progress stream.
"""

from __future__ import annotations

import argparse
import contextlib
import copy
import csv
import datetime as _datetime
import json
import math
import os
import re
import runpy
import sys
import tempfile
import time
import traceback
from collections.abc import Callable, Iterable, Sequence
from pathlib import Path
from typing import Any

import numpy as np

try:  # pragma: no cover - exercised through the forced-absence tests
    from scipy.optimize import minimize

    HAS_SCIPY = True
except ImportError:  # pragma: no cover - the minimal profile skips the dependency
    minimize = None
    HAS_SCIPY = False

# Ensure the sibling codegen service is importable when run as a script.
_SCRIPT_DIR = Path(__file__).parent.resolve()
if str(_SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPT_DIR))

# A large penalty for a parameter vector that leaves its bounds or domain.
PENALTY = 1e30
# Hard cap so a request can never launch an unbounded optimizer.
MAX_EVALUATIONS_LIMIT = 500
# Default wall-clock budget for one fit (seconds).
DEFAULT_MAX_SECONDS = 1800.0
# Default normalized Nelder-Mead simplex tolerance.
DEFAULT_XATOL = 1e-3

# Fit allow-list. Each field carries a physical sanity domain used to reject
# nonsensical bounds; the per-request bounds may only narrow this domain.
_FIT_FIELDS: dict[str, dict[str, tuple[float, float]]] = {
    "materials": {
        "d0": (0.0, 1e12),
        "eD": (0.0, 5.0),
        "kS0": (0.0, 1e40),
        "eKS": (0.0, 5.0),
    },
    "implicitSpecies": {"n": (0.0, 1e40)},
    "reactions": {
        "k0": (0.0, 1e40),
        "eK": (0.0, 5.0),
        "p0": (0.0, 1e40),
        "eP": (0.0, 5.0),
    },
    "traps": {
        "k0": (0.0, 1e40),
        "eK": (0.0, 5.0),
        "p0": (0.0, 1e40),
        "eP": (0.0, 5.0),
        "n": (0.0, 1e40),
    },
    "boundaryConditions": {"value": (-1e30, 1e30)},
    "sources": {"value": (-1e30, 1e30)},
    "temperature": {"value": (1.0, 1e6)},
}


class FitError(ValueError):
    """A request or objective error with a user-facing message."""


class FitLimitation(FitError):
    """A supported-in-principle workflow the current fitting scope refuses."""

    def __init__(self, message: str, code: str) -> None:
        super().__init__(message)
        self.code = code


class _FitCancelled(RuntimeError):
    """Raised between evaluations when the caller cancels the fit."""


class _FitBudgetExceeded(RuntimeError):
    """Raised when the evaluation or wall-clock budget is exhausted."""


def _is_number(value: Any) -> bool:
    """Whether a value is a finite real number (never a bool)."""
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(float(value))
    )


def _entry_id(entry: Any) -> int | None:
    if not isinstance(entry, dict):
        return None
    value = entry.get("id")
    if isinstance(value, int) and not isinstance(value, bool):
        return value
    if isinstance(value, float) and value.is_integer():
        return int(value)
    return None


def _entries(state: dict[str, Any], collection: str) -> list[dict[str, Any]]:
    raw = state.get(collection)
    if isinstance(raw, dict):
        return [raw]
    if not isinstance(raw, list):
        return []
    return [entry for entry in raw if isinstance(entry, dict)]


def _split_path(path: Any) -> tuple[str, int, str]:
    if not isinstance(path, str):
        raise FitError("Each fit parameter needs a string JSON path.")
    parts = path.split(".")
    if len(parts) != 3:
        raise FitError(f"Parameter path '{path}' must look like '<collection>.<id>.<field>'.")
    collection, raw_id, field = parts
    if collection not in _FIT_FIELDS:
        raise FitError(f"Parameter path '{path}' is not in the fitting allow-list.")
    if field not in _FIT_FIELDS[collection]:
        raise FitError(f"Parameter field '{field}' cannot be fitted on {collection}.")
    try:
        entry_id = int(raw_id)
    except ValueError as exc:
        raise FitError(f"Parameter path '{path}' needs an integer entry id.") from exc
    return collection, entry_id, field


def _find_entry(state: dict[str, Any], collection: str, entry_id: int, path: str) -> dict[str, Any]:
    for entry in _entries(state, collection):
        if _entry_id(entry) == entry_id:
            return entry
    raise FitError(f"Parameter path '{path}' does not match an entry in the case.")


def _raw_value(state: dict[str, Any], path: str) -> tuple[dict[str, Any], str, Any]:
    collection, entry_id, field = _split_path(path)
    entry = _find_entry(state, collection, entry_id, path)
    if field == "value" and collection == "temperature":
        kind = str(entry.get("kind", "")).lower()
        if kind != "constant":
            raise FitError(
                f"Parameter path '{path}' targets a {kind or 'non-constant'} temperature; only a constant temperature value can be fitted."
            )
    return entry, field, entry.get(field)


def _domain_for(path: str) -> tuple[float, float]:
    collection, _, field = _split_path(path)
    return _FIT_FIELDS[collection][field]


def _check_domain(path: str, value: float) -> None:
    low, high = _domain_for(path)
    if not math.isfinite(value):
        raise FitError(f"Parameter '{path}' must be finite.")
    # d0/kS0/k0/p0/n are non-negative; a zero value is accepted because a
    # disabled pathway is a legitimate (if weak) starting point.
    if value < low or value > high:
        raise FitError(
            f"Parameter '{path}' value {value:g} is outside the supported domain [{low:g}, {high:g}]."
        )


def read_parameter(state: dict[str, Any], path: str) -> float:
    """Read one numeric allow-listed parameter from a state."""
    _, _, value = _raw_value(state, path)
    if not _is_number(value):
        if isinstance(value, dict):
            raise FitError(
                f"Parameter '{path}' holds a callable or expression; only constant numeric values can be fitted."
            )
        raise FitError(f"Parameter '{path}' is missing or not numeric.")
    return float(value)


def apply_parameters(state: dict[str, Any], values: dict[str, float]) -> dict[str, Any]:
    """Apply fitted values to an already-deep-copied state."""
    for path, value in values.items():
        if not _is_number(value):
            raise FitError(f"Parameter '{path}' must receive a finite number.")
        _check_domain(path, float(value))
        entry, field, _ = _raw_value(state, path)
        entry[field] = float(value)
    return state


def validate_parameter_requests(state: dict[str, Any], requests: Any) -> list[dict[str, Any]]:
    """Validate fit rows against the state and return normalized rows."""
    if not isinstance(requests, list) or not requests:
        raise FitError("Select at least one fit parameter.")
    normalized: list[dict[str, Any]] = []
    seen: set[str] = set()
    for raw in requests:
        if not isinstance(raw, dict):
            raise FitError(
                "Each fit parameter must be an object with path, initial, min, max, and fit."
            )
        path = raw.get("path")
        if not isinstance(path, str) or path in seen:
            raise FitError(f"Duplicate or invalid fit parameter path: {path!r}.")
        seen.add(path)
        current = read_parameter(state, path)
        try:
            initial = float(raw.get("initial"))
            minimum = float(raw.get("min"))
            maximum = float(raw.get("max"))
        except (TypeError, ValueError) as exc:
            raise FitError(f"Parameter '{path}' needs finite initial/min/max values.") from exc
        for label, value in (("initial", initial), ("min", minimum), ("max", maximum)):
            if not math.isfinite(value):
                raise FitError(f"Parameter '{path}' {label} must be finite.")
        if minimum > initial or initial > maximum:
            raise FitError(f"Parameter '{path}' must satisfy min <= initial <= max.")
        if minimum == maximum:
            raise FitError(
                f"Parameter '{path}' needs min < max so the optimizer has a search range."
            )
        for label, value in (("min", minimum), ("initial", initial), ("max", maximum)):
            try:
                _check_domain(path, value)
            except FitError as exc:
                raise FitError(f"Parameter '{path}' {label}: {exc}") from exc
        normalized.append(
            {
                "path": path,
                "initial": initial,
                "min": minimum,
                "max": maximum,
                "fit": bool(raw.get("fit", True)),
                "current": current,
            }
        )
    if not any(row["fit"] for row in normalized):
        raise FitError("Select at least one parameter to fit.")
    return normalized


# ---------------------------------------------------------------------------
# CSV readers
# ---------------------------------------------------------------------------


def _clean_csv_text(text: Any) -> str:
    if not isinstance(text, str) or not text.strip():
        raise FitError("The measured CSV is empty.")
    return text.lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n")


def _csv_lines(text: str) -> list[str]:
    return [
        line.strip()
        for line in text.split("\n")
        if line.strip() and not line.lstrip().startswith("#")
    ]


def _delimiter_for(line: str) -> str:
    return ";" if line.count(";") > line.count(",") else ","


def _parse_numeric_row(cells: Sequence[str], label: str) -> list[float]:
    try:
        return [float(cell) for cell in cells]
    except ValueError as exc:
        raise FitError(f"{label} contains a non-numeric cell.") from exc


def _rows_to_arrays(
    *,
    text: str,
    label: str,
    allow_weights: bool,
    column: str | None,
    allow_extra_columns: bool = False,
) -> dict[str, np.ndarray]:
    lines = _csv_lines(text)
    if len(lines) < 2:
        raise FitError(f"The {label} needs at least two numeric rows.")
    delimiter = _delimiter_for(lines[0])
    raw_rows = [[cell.strip() for cell in line.split(delimiter)] for line in lines]
    header = raw_rows[0]
    try:
        float(next(cell for cell in header if cell))
        data_rows = raw_rows
        header = []
    except (ValueError, StopIteration):
        data_rows = raw_rows[1:]
    if len(data_rows) < 2:
        raise FitError(f"The {label} needs at least two numeric rows.")
    width = min(len(row) for row in data_rows)
    if width < 2:
        raise FitError(f"The {label} needs two numeric columns (x and value).")
    if not allow_extra_columns and width > (3 if allow_weights else 2) and column is None:
        raise FitError(f"The {label} has more than two numeric columns; name the value column.")
    value_index = 1
    if column is not None:
        if not header:
            raise FitError(f"The {label} needs a header row to select the '{column}' column.")
        normalized_header = [cell.strip() for cell in header]
        try:
            value_index = normalized_header.index(column)
        except ValueError as exc:
            raise FitError(f"The {label} has no '{column}' column.") from exc
        if value_index == 0:
            raise FitError("The value column cannot be the x/time column.")
    numeric = [_parse_numeric_row(row, label) for row in data_rows]
    x = np.array([row[0] for row in numeric], dtype=float)
    value = np.array([row[value_index] for row in numeric], dtype=float)
    if not np.all(np.isfinite(x)) or not np.all(np.isfinite(value)):
        raise FitError(f"The {label} contains non-finite numbers.")
    order = np.argsort(x, kind="stable")
    x = x[order]
    value = value[order]
    if np.any(np.diff(x) <= 0):
        raise FitError(
            f"The {label} x column must strictly increase; check for duplicate or unsorted samples."
        )
    result: dict[str, np.ndarray] = {"x": x, "value": value}
    if allow_weights and width >= 3:
        weights = np.array([row[2] for row in numeric], dtype=float)[order]
        if not np.all(np.isfinite(weights)) or np.any(weights <= 0):
            raise FitError(f"The {label} weight column must be finite and positive.")
        result["weights"] = weights
    else:
        result["weights"] = np.ones_like(x)
    return result


def parse_measured_csv(text: str, mode: str) -> dict[str, np.ndarray]:
    """Parse a measured CSV with an optional third weights column."""
    if mode not in ("time", "temperature"):
        raise FitError("Measurement mode must be 'time' or 'temperature'.")
    return _rows_to_arrays(
        text=_clean_csv_text(text),
        label="measured CSV",
        allow_weights=True,
        column=None,
    )


def parse_export_csv(text: Any, column: str | None = None) -> dict[str, np.ndarray]:
    """Parse a model export CSV (first column x, second value by default)."""
    return _rows_to_arrays(
        text=_clean_csv_text(text),
        label="model CSV",
        allow_weights=False,
        column=column,
        allow_extra_columns=True,
    )


# ---------------------------------------------------------------------------
# Temperature model and objective
# ---------------------------------------------------------------------------


class _UflShim:
    """Scalar subset used by authored analytic temperature expressions."""

    pi = math.pi

    @staticmethod
    def conditional(condition: Any, true_value: Any, false_value: Any) -> Any:
        return true_value if condition else false_value

    exp = staticmethod(math.exp)
    log = staticmethod(math.log)
    sqrt = staticmethod(math.sqrt)
    sin = staticmethod(math.sin)
    cos = staticmethod(math.cos)
    tanh = staticmethod(math.tanh)


def evaluate_temperature(state: dict[str, Any], times: Any) -> np.ndarray:
    """Evaluate the analytic case temperature at the supplied times."""
    entries = state.get("temperature")
    if not isinstance(entries, list) or not entries or not isinstance(entries[0], dict):
        raise FitError("Temperature-based fitting needs a temperature definition.")
    entry = entries[0]
    kind = str(entry.get("kind", "")).lower()
    time_array = np.asarray(times, dtype=float)
    if kind == "constant":
        value = entry.get("value")
        if not _is_number(value):
            raise FitError("The constant temperature has no numeric value.")
        return np.full_like(time_array, float(value), dtype=float)
    if kind in ("expression", "xt", "conditional"):
        args = entry.get("args")
        if isinstance(args, list) and "x" in args:
            raise FitLimitation(
                "Temperature-based fitting needs a uniform T(t); this temperature expression also depends on x.",
                "spatially-varying-temperature",
            )
        expression = entry.get("expr")
        if not isinstance(expression, str) or not expression.strip():
            raise FitError("The analytic temperature expression is empty.")
        values: list[float] = []
        namespace = {
            "__builtins__": {},
            "math": math,
            "ufl": _UflShim,
            "exp": math.exp,
            "log": math.log,
            "sqrt": math.sqrt,
            "pi": math.pi,
            "sin": math.sin,
            "cos": math.cos,
            "tanh": math.tanh,
        }
        for time_value in time_array:
            try:
                result = eval(expression, namespace, {"t": float(time_value)})  # noqa: S307 - trusted case expression
            except Exception as exc:  # noqa: BLE001
                raise FitError(
                    f"Could not evaluate the temperature expression at t={time_value:g}: {exc}"
                ) from exc
            if not _is_number(result):
                raise FitError("The temperature expression did not produce a finite number.")
            values.append(float(result))
        return np.array(values, dtype=float)
    if kind in ("checkpoint", "heat-handoff"):
        raise FitLimitation(
            "The fitting workflow supports analytic constant/expression/conditional temperatures. Heat-handoff and checkpoint temperature fields are not supported.",
            "heat-handoff-temperature",
        )
    raise FitLimitation(
        f"Temperature kind '{kind or 'unknown'}' cannot be sampled for fitting.",
        "unsupported-temperature",
    )


def _window_mask(values: np.ndarray, window: Any) -> np.ndarray:
    if window is None:
        return np.ones_like(values, dtype=bool)
    if not isinstance(window, dict):
        raise FitError("The fit window must be an object with min and max.")
    try:
        minimum = float(window.get("min"))
        maximum = float(window.get("max"))
    except (TypeError, ValueError) as exc:
        raise FitError("The fit window needs finite min and max values.") from exc
    if not math.isfinite(minimum) or not math.isfinite(maximum) or minimum >= maximum:
        raise FitError("The fit window must satisfy min < max.")
    return (values >= minimum) & (values <= maximum)


def _objective(residuals: np.ndarray, weights: np.ndarray, name: str) -> float:
    if residuals.size == 0:
        raise FitError("The measured curve has no samples inside the model range and fit window.")
    total_weight = float(np.sum(weights))
    if total_weight <= 0:
        raise FitError("The measured weights must sum to a positive value.")
    if name == "mae":
        return float(np.sum(weights * np.abs(residuals)) / total_weight)
    return float(math.sqrt(float(np.sum(weights * residuals * residuals) / total_weight)))


def compare_time(
    model: dict[str, np.ndarray],
    measured: dict[str, np.ndarray],
    objective_name: str,
    window: Any = None,
) -> dict[str, Any]:
    """Compare a model series with measured samples on the measured time grid."""
    measured_mask = _window_mask(measured["x"], window)
    x_measured = measured["x"][measured_mask]
    y_measured = measured["value"][measured_mask]
    weights = measured["weights"][measured_mask]
    model_x = model["x"]
    model_y = model["value"]
    overlap = (x_measured >= model_x.min()) & (x_measured <= model_x.max())
    x_measured = x_measured[overlap]
    y_measured = y_measured[overlap]
    weights = weights[overlap]
    if x_measured.size < 2:
        raise FitError(
            "The measured time range does not overlap the model export; check the CSV and the fit window."
        )
    predicted = np.interp(x_measured, model_x, model_y)
    value = _objective(predicted - y_measured, weights, objective_name)
    return {
        "objective": value,
        "points": [
            {"x": float(x), "value": float(y)} for x, y in zip(x_measured, predicted, strict=True)
        ],
        "measured": [
            {"x": float(x), "value": float(y)} for x, y in zip(x_measured, y_measured, strict=True)
        ],
        "curve": [
            {"x": float(x), "value": float(y)} for x, y in zip(model_x, model_y, strict=True)
        ],
        "xLabel": "t (s)",
    }


def _increasing_segment(values: np.ndarray) -> tuple[int, int]:
    """Longest strictly increasing contiguous run as [start, end)."""
    best_start = best_end = 0
    start = 0
    for index in range(1, len(values)):
        if values[index] <= values[index - 1]:
            start = index
        elif index - start > best_end - best_start:
            best_start, best_end = start, index + 1
    if len(values) - start > best_end - best_start:
        best_start, best_end = start, len(values)
    return best_start, best_end


def compare_temperature(
    model: dict[str, np.ndarray],
    measured: dict[str, np.ndarray],
    objective_name: str,
    window: Any = None,
    state: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Compare a model series with measured flux interpolated onto model T(t)."""
    if state is None:
        raise FitError("Temperature-based fitting needs the case state for T(t).")
    temperatures = evaluate_temperature(state, model["x"])
    start, end = _increasing_segment(temperatures)
    if end - start < 2:
        raise FitError(
            "The model temperature never increases; temperature-based fitting needs a ramp."
        )
    temperatures = temperatures[start:end]
    model_values = model["value"][start:end]
    temperature_mask = _window_mask(temperatures, window)
    temperatures = temperatures[temperature_mask]
    model_values = model_values[temperature_mask]
    measured_mask = _window_mask(measured["x"], window)
    measured_temperature = measured["x"][measured_mask]
    measured_value = measured["value"][measured_mask]
    measured_weights = measured["weights"][measured_mask]
    overlap = (temperatures >= measured_temperature.min()) & (
        temperatures <= measured_temperature.max()
    )
    temperatures = temperatures[overlap]
    model_values = model_values[overlap]
    if temperatures.size < 2:
        raise FitError(
            "The measured temperature range does not overlap the model ramp; check the CSV and the fit window."
        )
    predicted_measured = np.interp(temperatures, measured_temperature, measured_value)
    weights = np.interp(temperatures, measured_temperature, measured_weights)
    value = _objective(model_values - predicted_measured, weights, objective_name)
    return {
        "objective": value,
        "points": [
            {"x": float(x), "value": float(y)}
            for x, y in zip(temperatures, model_values, strict=True)
        ],
        "measured": [
            {"x": float(x), "value": float(y)}
            for x, y in zip(temperatures, predicted_measured, strict=True)
        ],
        "curve": [
            {"x": float(x), "value": float(y)}
            for x, y in zip(temperatures, model_values, strict=True)
        ],
        "xLabel": "T (K)",
    }


# ---------------------------------------------------------------------------
# Forward-model runner
# ---------------------------------------------------------------------------


def run_generated_model(state: dict[str, Any], workdir: Path) -> None:
    """Generate and execute one model inside ``workdir`` serially."""
    import festim_service

    generated = festim_service.generate_model_py(
        {"state": state, "includeComments": False, "includeShebang": False}
    )
    if not generated.get("success"):
        raise FitError(str(generated.get("error") or "model.py generation failed."))
    model_py = generated.get("modelPy")
    if not isinstance(model_py, str) or not model_py:
        raise FitError("model.py generation produced no script.")
    script = workdir / "model.py"
    script.write_text(model_py, encoding="utf-8")
    cwd = Path.cwd()
    try:
        with contextlib.chdir(workdir):
            with open(workdir / "eval.log", "w", encoding="utf-8") as log:
                with contextlib.redirect_stdout(log), contextlib.redirect_stderr(log):
                    runpy.run_path(str(script), run_name="__main__")
    finally:
        os.chdir(cwd)


def _read_target_csv(
    workdir: Path, target_filename: str, column: str | None
) -> dict[str, np.ndarray]:
    if (
        not target_filename
        or target_filename in (".", "..")
        or Path(target_filename).name != target_filename
    ):
        raise FitError("The target export filename must be a plain file name.")
    target = workdir / target_filename
    if not target.is_file():
        raise FitError(
            f"The model did not write {target_filename}; check that the export is enabled for this case."
        )
    return parse_export_csv(target.read_text(encoding="utf-8"), column)


def _evaluate_candidate(
    state: dict[str, Any],
    values: dict[str, float],
    measured: dict[str, np.ndarray],
    mode: str,
    objective_name: str,
    window: Any,
    target_filename: str,
    target_column: str | None,
    runner: Callable[[dict[str, Any], Path], None],
) -> dict[str, Any]:
    candidate = copy.deepcopy(state)
    apply_parameters(candidate, values)
    with tempfile.TemporaryDirectory(prefix="nuke-festim-fit-eval-") as temporary:
        workdir = Path(temporary)
        runner(candidate, workdir)
        model = _read_target_csv(workdir, target_filename, target_column)
    if mode == "time":
        comparison = compare_time(model, measured, objective_name, window)
    else:
        comparison = compare_temperature(model, measured, objective_name, window, state=candidate)
    return comparison


# ---------------------------------------------------------------------------
# Optimizer
# ---------------------------------------------------------------------------


def minimize_objective(
    function: Callable[[np.ndarray], float],
    initial: Sequence[float],
    minimums: Sequence[float],
    maximums: Sequence[float],
    *,
    max_evaluations: int = 100,
    fatol: float | None = None,
    xatol: float = DEFAULT_XATOL,
) -> Any:
    """Nelder-Mead on normalized coordinates; returns the scipy OptimizeResult.

    The decoded physical vector is available as ``result.x``; ``result.u``
    keeps the normalized coordinates. A missing scipy dependency is reported
    by the caller before this function is used.
    """
    if minimize is None:
        raise FitError("scipy is required for fitting.")
    lower = np.asarray(minimums, dtype=float)
    upper = np.asarray(maximums, dtype=float)
    if lower.shape != upper.shape or lower.shape != np.asarray(initial).shape:
        raise FitError("Optimizer bounds and initial values must have the same length.")
    if np.any(upper <= lower):
        raise FitError("Every fitted parameter needs min < max.")
    span = upper - lower
    x0 = np.asarray(initial, dtype=float)
    u0 = np.clip((x0 - lower) / span, 0.0, 1.0)

    def decode(u: np.ndarray) -> np.ndarray:
        return lower + np.asarray(u, dtype=float) * span

    def wrapped(u: np.ndarray) -> float:
        return float(function(decode(u)))

    # scipy's default initial simplex step is 0.00025 at a zero coordinate,
    # which immediately satisfies a milliscale xatol. Start with a 5 % step
    # so the simplex actually explores the bounded interval.
    step = 0.05
    simplex = [u0]
    for index in range(u0.size):
        vertex = np.array(u0, dtype=float)
        direction = -step if vertex[index] + step > 1.0 else step
        vertex[index] = min(1.0, max(0.0, vertex[index] + direction))
        simplex.append(vertex)
    options: dict[str, Any] = {
        "maxiter": max(1, int(max_evaluations)),
        "maxfev": max(1, int(max_evaluations)),
        "xatol": float(xatol),
        "disp": False,
        "initial_simplex": np.asarray(simplex, dtype=float),
    }
    if fatol is not None and math.isfinite(fatol) and fatol > 0:
        options["fatol"] = float(fatol)
    result = minimize(wrapped, u0, method="Nelder-Mead", options=options)
    result["u"] = np.asarray(result.x, dtype=float)
    result["x"] = decode(result.x)
    return result


# ---------------------------------------------------------------------------
# Fit orchestration
# ---------------------------------------------------------------------------


def _artifact_directory(output_directory: Any) -> Path:
    root = (
        Path(output_directory)
        if isinstance(output_directory, str) and output_directory
        else Path(tempfile.mkdtemp(prefix="nuke-festim-fit-"))
    )
    stamp = _datetime.datetime.now(_datetime.UTC).strftime("%Y%m%dT%H%M%SZ")
    target = root / "fits" / stamp
    suffix = 1
    while target.exists():
        suffix += 1
        target = root / "fits" / f"{stamp}-{suffix}"
    target.mkdir(parents=True, exist_ok=False)
    return target


def _write_curve_csv(path: Path, curve: Iterable[dict[str, float]]) -> None:
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        writer.writerow(["x", "value"])
        for point in curve:
            writer.writerow([point["x"], point["value"]])


def _portable_report_text(text: str) -> str:
    """Replace absolute filesystem paths so the report stays portable."""
    return re.sub(r"[A-Za-z]:\\[^\s]+|(?<!\w)/[^\s]+", "<path>", text)


def _write_report(
    path: Path,
    *,
    mode: str,
    objective_name: str,
    initial_objective: float | None,
    best_objective: float | None,
    rows: list[dict[str, Any]],
    warnings: list[str],
) -> None:
    lines = [
        "# TDS fit report",
        "",
        f"- Measurement mode: {mode}",
        f"- Objective: {objective_name.upper()}",
        f"- Initial objective: {initial_objective:g}"
        if initial_objective is not None
        else "- Initial objective: n/a",
        f"- Best objective: {best_objective:g}"
        if best_objective is not None
        else "- Best objective: n/a",
        "",
        "| Parameter | Initial | Best | Min | Max |",
        "| --- | ---: | ---: | ---: | ---: |",
    ]
    for row in rows:
        best = row.get("best")
        lines.append(
            f"| {row['path']} | {row['initial']:.6g} | {best:.6g} | {row['min']:.6g} | {row['max']:.6g} |"
            if isinstance(best, (int, float))
            else f"| {row['path']} | {row['initial']:.6g} | n/a | {row['min']:.6g} | {row['max']:.6g} |"
        )
    if warnings:
        lines.extend(
            [
                "",
                "## Warnings",
                "",
                *[f"- {_portable_report_text(warning)}" for warning in warnings],
            ]
        )
    lines.extend(
        [
            "",
            "A fit is not a unique material measurement. Several parameters can trade off against each other; treat the result as a starting point and check the objective history.",
        ]
    )
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def _fit_error(message: str, *, limitation: str | None = None) -> dict[str, Any]:
    result: dict[str, Any] = {"success": False, "status": "failed", "error": message}
    if limitation is not None:
        result["limitation"] = limitation
    return result


def _has_heat_handoff(state: dict[str, Any]) -> bool:
    """Whether the case uses the steady heat handoff (unsupported by fitting)."""
    temperatures = state.get("temperature")
    if isinstance(temperatures, list) and any(
        isinstance(entry, dict) and str(entry.get("kind", "")).lower() == "heat-handoff"
        for entry in temperatures
    ):
        return True
    heat_problems = state.get("heatProblem")
    return isinstance(heat_problems, list) and any(
        isinstance(entry, dict) and entry.get("handoff") is True for entry in heat_problems
    )


def fit_case(
    request: dict[str, Any],
    *,
    runner: Callable[[dict[str, Any], Path], None] | None = None,
    progress_callback: Callable[[dict[str, Any]], None] | None = None,
    cancel_check: Callable[[], bool] | None = None,
) -> dict[str, Any]:
    """Run a bounded derivative-free fit and return a serializable result."""
    started = time.monotonic()
    state = request.get("state")
    if not isinstance(state, dict):
        return _fit_error("Case state must be a JSON object.")
    if _has_heat_handoff(state):
        return _fit_error(
            "Fitting does not support heat-handoff cases. Use an analytic constant/expression/conditional temperature, or fit the heat model separately.",
            limitation="heat-handoff-temperature",
        )
    mode = request.get("mode", "time")
    if mode not in ("time", "temperature"):
        return _fit_error("Measurement mode must be 'time' or 'temperature'.")
    objective_name = str(request.get("objective", "rmse")).lower()
    if objective_name not in ("mae", "rmse"):
        return _fit_error("Objective must be 'mae' or 'rmse'.")
    target_filename = request.get("targetFilename")
    if not isinstance(target_filename, str) or not target_filename:
        return _fit_error("Select a target export CSV.")
    target_column = request.get("targetColumn")
    if target_column is not None and not isinstance(target_column, str):
        return _fit_error("The target column must be a string when supplied.")
    try:
        measured = parse_measured_csv(request.get("measuredCsv"), mode)
    except FitError as exc:
        return _fit_error(str(exc))
    try:
        parameters = validate_parameter_requests(state, request.get("parameters"))
    except FitError as exc:
        return _fit_error(str(exc))
    if not HAS_SCIPY or minimize is None:
        return _fit_error(
            "scipy is not installed in the selected Python environment. Install scipy to use the fitting workflow.",
            limitation="missing-scipy",
        )
    try:
        max_evaluations = int(request.get("maxEvaluations", 100))
        max_seconds = float(request.get("maxSeconds", DEFAULT_MAX_SECONDS))
    except (TypeError, ValueError):
        return _fit_error("The evaluation and time budgets must be numbers.")
    if max_evaluations < 2:
        return _fit_error("The fit needs at least two evaluations.")
    max_evaluations = min(max_evaluations, MAX_EVALUATIONS_LIMIT)
    if not math.isfinite(max_seconds) or max_seconds <= 0:
        return _fit_error("The fit time budget must be positive.")
    try:
        artifact_dir = _artifact_directory(request.get("outputDirectory"))
    except OSError as exc:
        return _fit_error(f"Could not create the fit artifact directory: {exc}")

    active = [row for row in parameters if row["fit"]]
    lower = [row["min"] for row in active]
    upper = [row["max"] for row in active]
    initial = [row["initial"] for row in active]
    history: list[dict[str, Any]] = []
    warnings: list[str] = []
    evaluation_errors: list[str] = []
    cache: dict[tuple[float, ...], dict[str, Any]] = {}
    best: dict[str, Any] = {"objective": None, "values": None, "comparison": None}
    evaluations = 0
    deadline = started + max_seconds
    active_runner = runner or run_generated_model
    initial_values = {row["path"]: row["initial"] for row in active}

    def emit(status: str = "running", **extra: Any) -> None:
        if progress_callback is None:
            return
        payload: dict[str, Any] = {
            "status": status,
            "evaluation": evaluations,
            "maxEvaluations": max_evaluations,
            "elapsedSeconds": time.monotonic() - started,
            "history": history[-25:],
        }
        if best["objective"] is not None:
            payload["bestObjective"] = best["objective"]
            payload["bestParameters"] = best["values"]
        if history:
            payload["latestHistory"] = history[-1]
        payload.update(extra)
        progress_callback(payload)

    def check_stop() -> None:
        if cancel_check is not None and cancel_check():
            raise _FitCancelled("Fit cancelled.")
        if time.monotonic() > deadline:
            raise _FitBudgetExceeded("The fit time budget was exceeded.")

    def evaluate(values: dict[str, float], *, count: bool = True) -> dict[str, Any]:
        nonlocal evaluations
        key = tuple(float(values[path]) for path in [row["path"] for row in active])
        if key in cache:
            return cache[key]
        if count:
            if evaluations >= max_evaluations:
                raise _FitBudgetExceeded("The evaluation budget was exceeded.")
            evaluations += 1
        comparison = _evaluate_candidate(
            state,
            values,
            measured,
            mode,
            objective_name,
            request.get("window"),
            target_filename,
            target_column,
            active_runner,
        )
        cache[key] = comparison
        entry = {
            "iteration": len(history) + 1,
            "objective": comparison["objective"],
            "parameters": {path: float(value) for path, value in values.items()},
        }
        history.append(entry)
        if best["objective"] is None or comparison["objective"] < best["objective"]:
            best.update(
                objective=comparison["objective"], values=dict(values), comparison=comparison
            )
        emit()
        return comparison

    try:
        check_stop()
        initial_comparison = evaluate(initial_values)
        initial_curve = initial_comparison["curve"]
        initial_objective = initial_comparison["objective"]
    except _FitCancelled as exc:
        return _finish_cancelled(exc, history, parameters, artifact_dir, started)
    except _FitBudgetExceeded as exc:
        return _finish_budget(exc, history, parameters, artifact_dir, started)
    except Exception as exc:  # noqa: BLE001 - a broken environment is a result
        return _fit_error(f"The initial forward run failed: {exc}")

    def objective_for_parameters(physical: np.ndarray) -> float:
        check_stop()
        values = {row["path"]: float(value) for row, value in zip(active, physical, strict=True)}
        outside = False
        for row in active:
            value = values[row["path"]]
            domain_low, domain_high = _domain_for(row["path"])
            if (
                not math.isfinite(value)
                or value < row["min"]
                or value > row["max"]
                or value < domain_low
                or value > domain_high
            ):
                outside = True
                break
        if outside:
            # Out-of-bounds simplex vertices get a large penalty, matching the
            # workshop objective, without launching a solver.
            entry = {
                "iteration": len(history) + 1,
                "objective": PENALTY,
                "parameters": values,
            }
            history.append(entry)
            emit()
            return PENALTY
        try:
            return evaluate(values)["objective"]
        except Exception as exc:  # noqa: BLE001 - a failed run is a penalty row
            evaluation_errors.append(str(exc))
            entry = {
                "iteration": len(history) + 1,
                "objective": PENALTY,
                "parameters": values,
            }
            history.append(entry)
            emit(lastError=str(exc))
            return PENALTY

    fatol_raw = request.get("fatol")
    try:
        fatol = (
            float(fatol_raw) if fatol_raw is not None else max(1e-12, abs(initial_objective) * 1e-6)
        )
        xatol = float(request.get("xatol", DEFAULT_XATOL))
    except (TypeError, ValueError):
        return _fit_error("fatol and xatol must be numbers.")
    if not math.isfinite(fatol) or fatol <= 0 or not math.isfinite(xatol) or xatol <= 0:
        return _fit_error("fatol and xatol must be positive finite numbers.")

    status = "failed"
    message = ""
    try:
        scipy_result = minimize_objective(
            objective_for_parameters,
            initial,
            lower,
            upper,
            max_evaluations=max(1, max_evaluations - 1),
            fatol=fatol,
            xatol=xatol,
        )
        message = str(getattr(scipy_result, "message", "") or "")
        status = "converged" if bool(getattr(scipy_result, "success", False)) else "stopped"
        if "maximum number of function evaluations" in message.lower():
            status = "budget-exceeded"
    except _FitCancelled as exc:
        return _finish_cancelled(exc, history, parameters, artifact_dir, started)
    except _FitBudgetExceeded as exc:
        return _finish_budget(exc, history, parameters, artifact_dir, started)
    except Exception as exc:  # noqa: BLE001 - optimizer failures become results
        message = str(exc)
        status = "failed"

    if best["objective"] is None or best["values"] is None:
        return _fit_error("Every evaluation failed; check the target export and the model log.")
    final_comparison = best["comparison"]
    if final_comparison is None:
        try:
            final_comparison = evaluate(best["values"], count=False)
        except (FitError, OSError, RuntimeError) as exc:
            return _fit_error(f"The best fit could not be evaluated for the result chart: {exc}")

    result_rows = []
    for row in parameters:
        best_value = best["values"].get(row["path"]) if row["fit"] else row["current"]
        result_rows.append({**row, "best": best_value})
    best_curve = final_comparison["curve"]
    measured_curve = final_comparison["measured"]
    _write_curve_csv(artifact_dir / "predicted.csv", best_curve)
    _write_curve_csv(artifact_dir / "best.csv", best_curve)
    _write_curve_csv(artifact_dir / "initial.csv", initial_curve)
    (artifact_dir / "history.json").write_text(
        json.dumps({"history": history, "parameters": result_rows}, indent=2) + "\n",
        encoding="utf-8",
    )
    if evaluation_errors:
        warnings.append(
            f"{len(evaluation_errors)} evaluation(s) failed and received the penalty objective; the first error was: {evaluation_errors[0]}"
        )
    _write_report(
        artifact_dir / "report.md",
        mode=mode,
        objective_name=objective_name,
        initial_objective=initial_objective,
        best_objective=best["objective"],
        rows=result_rows,
        warnings=warnings,
    )
    emit(status)
    return {
        "success": True,
        "status": status,
        "message": message or status,
        "parameters": result_rows,
        "initialObjective": initial_objective,
        "bestObjective": best["objective"],
        "objective": objective_name,
        "mode": mode,
        "history": history,
        "measuredCurve": measured_curve,
        "initialCurve": initial_curve,
        "bestCurve": best_curve,
        "xLabel": final_comparison["xLabel"],
        "artifactDirectory": str(artifact_dir.resolve()),
        "artifacts": {
            "bestCsv": str((artifact_dir / "best.csv").resolve()),
            "predictedCsv": str((artifact_dir / "predicted.csv").resolve()),
            "initialCsv": str((artifact_dir / "initial.csv").resolve()),
            "historyJson": str((artifact_dir / "history.json").resolve()),
            "report": str((artifact_dir / "report.md").resolve()),
        },
        "report": (artifact_dir / "report.md").read_text(encoding="utf-8"),
        "warnings": warnings,
        "elapsedSeconds": time.monotonic() - started,
    }


def _finish_cancelled(
    error: Exception,
    history: list[dict[str, Any]],
    parameters: list[dict[str, Any]],
    artifact_dir: Path,
    started: float,
) -> dict[str, Any]:
    """Return a cancelled result with the partial history."""
    _write_partial_history(artifact_dir, history, parameters)
    result = _fit_error(str(error), limitation="cancelled")
    result.update(
        {
            "status": "cancelled",
            "limitation": "cancelled",
            "history": history,
            "parameters": parameters,
            "artifactDirectory": str(artifact_dir.resolve()),
            "elapsedSeconds": time.monotonic() - started,
        }
    )
    return result


def _finish_budget(
    error: Exception,
    history: list[dict[str, Any]],
    parameters: list[dict[str, Any]],
    artifact_dir: Path,
    started: float,
) -> dict[str, Any]:
    _write_partial_history(artifact_dir, history, parameters)
    result = _fit_error(str(error), limitation="budget-exceeded")
    result.update(
        {
            "status": "budget-exceeded",
            "limitation": "budget-exceeded",
            "history": history,
            "parameters": parameters,
            "artifactDirectory": str(artifact_dir.resolve()),
            "elapsedSeconds": time.monotonic() - started,
        }
    )
    return result


def _write_partial_history(
    artifact_dir: Path, history: list[dict[str, Any]], parameters: list[dict[str, Any]]
) -> None:
    try:
        (artifact_dir / "history.json").write_text(
            json.dumps({"history": history, "parameters": parameters, "partial": True}, indent=2)
            + "\n",
            encoding="utf-8",
        )
    except OSError:
        pass


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def main() -> int:
    """CLI entry point: read a JSON request and print progress/result lines."""
    parser = argparse.ArgumentParser(description="TDS fitting service for festim-studio.")
    parser.add_argument("--request", required=True, help="Path to JSON request file.")
    args = parser.parse_args()
    try:
        request = json.loads(Path(args.request).read_text(encoding="utf-8"))
        if not isinstance(request, dict):
            raise FitError("Request file must contain a JSON object.")
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"type": "fit-result", "result": _fit_error(str(exc))}))
        return 1

    def progress(payload: dict[str, Any]) -> None:
        print(json.dumps({"type": "fit-progress", **payload}), flush=True)

    try:
        result = fit_case(request, progress_callback=progress)
    except Exception as exc:  # noqa: BLE001
        print(traceback.format_exc(), file=sys.stderr, flush=True)
        result = _fit_error(str(exc))
    print(json.dumps({"type": "fit-result", "result": result}), flush=True)
    return 0 if result.get("success") else 1


if __name__ == "__main__":
    sys.exit(main())
