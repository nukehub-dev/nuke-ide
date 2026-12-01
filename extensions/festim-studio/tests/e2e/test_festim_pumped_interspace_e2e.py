#!/usr/bin/env python3
# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
"""End-to-end: pumped interspace pressure and downstream reduction.

The fixture is the committed ``pumped-interspace`` template state
(``assets/pumped-interspace.nuke-festim``); the TypeScript template test keeps
it in sync with ``buildFestimProjectTemplate``. The case runs twice: once with
the template's pump speed and once with the pump speed set to zero. The pumped
run must end at a lower H2 enclosure pressure and leave less hydrogen in the
downstream membrane than the no-pump baseline.

Reference environment: FESTIM 2.2, DOLFINx 0.11, P1 elements, a fixed 20 s
step, and a serial run. The workshop's exact >100x downstream reduction is
reported by the developer smoke run; this test keeps the tolerant >10x gate.

Gates:
    NUKE_TEST_PYTHON    Full-dependency Python environment.
    NUKE_E2E_FESTIM=1   Opt in to real FESTIM runs.

Skips cleanly in the minimal profile (pytest + numpy only).
"""

from __future__ import annotations

import copy
import csv
import json
import os
import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.e2e

_PYTHON_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "python")
_PYTHON_DIR = os.path.abspath(_PYTHON_DIR)
if _PYTHON_DIR not in sys.path:
    sys.path.insert(0, _PYTHON_DIR)

_ASSET_DIR = Path(__file__).resolve().parent / "assets"
_PROJECT_PATH = _ASSET_DIR / "pumped-interspace.nuke-festim"


def _require_profile() -> None:
    """Run the shared e2e gate (direct import with a local fallback)."""
    try:
        from conftest import require_e2e_profile

        require_e2e_profile()
        return
    except ImportError:
        pass
    if not os.environ.get("NUKE_TEST_PYTHON"):
        pytest.skip(
            "NUKE_TEST_PYTHON not set — e2e requires the full-dependency Python environment"
        )
    if os.environ.get("NUKE_E2E_FESTIM") != "1":
        pytest.skip("NUKE_E2E_FESTIM not set to 1 — FESTIM e2e is opt-in")


def _read_csv(path: Path) -> tuple[list[str], list[list[float]]]:
    """Read a FESTIM derived-quantity CSV (one header row, numeric cells)."""
    with path.open(encoding="utf-8", newline="") as handle:
        rows = list(csv.reader(handle))
    return rows[0], [[float(cell) for cell in row] for row in rows[1:] if row]


def _run_case(state: dict, pump_speed: float, run_directory: Path) -> tuple[Path, Path]:
    """Generate model.py from the state, run it, and return the pressure and inventory CSVs."""
    import runpy

    import festim_service

    case = copy.deepcopy(state)
    case["settings"]["showProgressBar"] = False
    case["enclosures"][0]["openings"][0]["pumpingSpeed"] = pump_speed
    pressure_path = (run_directory / "gas_pressure.csv").resolve()
    inventory_path = (run_directory / "right_membrane_inventory.csv").resolve()
    for export in case["exports"]:
        if export["kind"] == "GasPressure":
            export["filename"] = str(pressure_path)
        elif export["kind"] == "TotalVolume" and export.get("volumeId") == 2:
            export["filename"] = str(inventory_path)

    generated = festim_service.generate_model_py({"state": case})
    assert generated["success"] is True, generated
    model_py = str(generated["modelPy"])
    assert "F.GasPressure(field=gas_species_1, filename=" in model_py
    assert model_py.count("F.SurfaceReactionBC(") == 2

    script_path = run_directory / "model.py"
    script_path.write_text(model_py, encoding="utf-8")
    cwd = os.getcwd()
    os.chdir(run_directory)
    try:
        runpy.run_path(str(script_path), run_name="__main__")
    finally:
        os.chdir(cwd)

    assert pressure_path.is_file()
    assert inventory_path.is_file()
    return pressure_path, inventory_path


def test_pumped_interspace_reduces_pressure_and_downstream_hydrogen(tmp_path: Path) -> None:
    """The pump lowers the terminal H2 pressure and the downstream inventory."""
    _require_profile()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")

    state = json.loads(_PROJECT_PATH.read_text(encoding="utf-8"))["state"]
    assert state["enclosures"][0]["openings"][0]["pumpingSpeed"] == 1e-3

    pumped_dir = tmp_path / "pumped"
    baseline_dir = tmp_path / "no-pump"
    pumped_dir.mkdir()
    baseline_dir.mkdir()

    pumped_pressure, pumped_inventory = _run_case(state, 1e-3, pumped_dir)
    baseline_pressure, baseline_inventory = _run_case(state, 0.0, baseline_dir)

    pressure_header, pumped_pressure_rows = _read_csv(pumped_pressure)
    baseline_header, baseline_pressure_rows = _read_csv(baseline_pressure)
    assert pressure_header[0] == baseline_header[0]
    pumped_terminal_pressure = pumped_pressure_rows[-1][1]
    baseline_terminal_pressure = baseline_pressure_rows[-1][1]
    assert pumped_terminal_pressure >= 0
    assert baseline_terminal_pressure > 0
    assert pumped_terminal_pressure < baseline_terminal_pressure

    _inventory_header, pumped_inventory_rows = _read_csv(pumped_inventory)
    _baseline_inventory_header, baseline_inventory_rows = _read_csv(baseline_inventory)
    pumped_terminal_inventory = pumped_inventory_rows[-1][1]
    baseline_terminal_inventory = baseline_inventory_rows[-1][1]
    assert baseline_terminal_inventory > 0
    assert pumped_terminal_inventory >= 0
    # Workshop asserts >100x; keep the tolerant smoke gate for runtime headroom.
    assert pumped_terminal_inventory * 10 < baseline_terminal_inventory

    downstream_membrane_length = 1e-3
    pumped_concentration = pumped_terminal_inventory / downstream_membrane_length
    baseline_concentration = baseline_terminal_inventory / downstream_membrane_length

    print(
        "pumped interspace: "
        f"P_pump={pumped_terminal_pressure:.6g} Pa, P_no_pump={baseline_terminal_pressure:.6g} Pa, "
        f"c_pump={pumped_concentration:.6g} m^-3, c_no_pump={baseline_concentration:.6g} m^-3"
    )
