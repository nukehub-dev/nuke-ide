#!/usr/bin/env python3
# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
"""End-to-end: the generated two-trap TDS model runs and writes its outputs.

The state mirrors the shipped 1D TDS starter (20 um tungsten, graded 698-point
mesh, Gaussian implantation, two Arrhenius traps, conditional 8 K/s ramp).
The generated ``model.py`` is executed, the three inventory CSVs and the two
surface-flux CSVs must exist with finite positive values, and the three
Profile1D exports must hold the in-memory profiles at 400, 450, and 500 s.

Gates:
    NUKE_TEST_PYTHON    Full-dependency Python environment.
    NUKE_E2E_FESTIM     Set to ``1`` to enable FESTIM end-to-end runs.

Skips cleanly in the minimal profile (pytest + numpy only).
"""

from __future__ import annotations

import csv
import math
import os
import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.e2e

_PYTHON_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "python")
_PYTHON_DIR = os.path.abspath(_PYTHON_DIR)
if _PYTHON_DIR not in sys.path:
    sys.path.insert(0, _PYTHON_DIR)

AVOGADRO = 6.02214076e23
W_ATOM_DENSITY = 6.3e28 / AVOGADRO
INCIDENT_FLUX = 2.5e19 / AVOGADRO
IMPLANT_RANGE = 4.5e-9
IMPLANT_WIDTH = 2.5e-9
THICKNESS = 20e-6
IMPLANT_TIME = 400
START_TDS = 450
FINAL_TIME = 500
PROFILE_TIMES = [IMPLANT_TIME, START_TDS, FINAL_TIME]
TRAP_K0 = 4.1e-7 / ((1.1e-10) ** 2 * 6 * W_ATOM_DENSITY)
VERTEX_COUNT = 200 + 299 + 199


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


def _block(start: float, end: float, count: int) -> list[float]:
    block = [start + ((end - start) * index) / (count - 1) for index in range(count)]
    block[0] = start
    block[-1] = end
    return block


def _vertices() -> list[float]:
    return _block(0, 30e-9, 200) + _block(30e-9, 3e-6, 300)[1:] + _block(3e-6, THICKNESS, 200)[1:]


def _source_expression() -> str:
    return (
        f"ufl.conditional(t <= {IMPLANT_TIME}, {INCIDENT_FLUX!r}, 0)"
        f" * (1 / ({IMPLANT_WIDTH!r} * ufl.sqrt(2 * ufl.pi)))"
        f" * ufl.exp(-0.5 * ((x[0] - {IMPLANT_RANGE!r}) / {IMPLANT_WIDTH!r}) ** 2)"
    )


def _tds_state() -> dict:
    """State mirroring the shipped two-trap TDS template defaults."""
    return {
        "metadata": {"name": "1D TDS — tungsten with two traps"},
        "mesh": [
            {
                "id": 1,
                "kind": "mesh1d",
                "coordinateSystem": "cartesian",
                "meshDimension": 1,
                "vertices": _vertices(),
            }
        ],
        "materials": [{"id": 1, "name": "Tungsten", "d0": 4.1e-7, "eD": 0.39}],
        "subdomains": [
            {"id": 1, "kind": "volume", "borders": [0, THICKNESS], "materialId": 1},
            {"id": 1, "kind": "surface", "x": 0},
            {"id": 2, "kind": "surface", "x": THICKNESS},
        ],
        "species": [
            {"id": 1, "name": "H", "mobile": True},
            {"id": 2, "name": "trapped_H1", "mobile": False},
            {"id": 3, "name": "trapped_H2", "mobile": False},
        ],
        "implicitSpecies": [
            {"id": 4, "name": "empty_trap1", "n": 1.3e-3 * W_ATOM_DENSITY, "others": [2]},
            {"id": 5, "name": "empty_trap2", "n": 4e-4 * W_ATOM_DENSITY, "others": [3]},
        ],
        "reactions": [
            {
                "id": 1,
                "kind": "arrhenius",
                "name": "trapping_reaction_1",
                "reactants": [1, 4],
                "products": [2],
                "volumeId": 1,
                "k0": TRAP_K0,
                "eK": 0.39,
                "p0": 1e13,
                "eP": 0.87,
            },
            {
                "id": 2,
                "kind": "arrhenius",
                "name": "trapping_reaction_2",
                "reactants": [1, 5],
                "products": [3],
                "volumeId": 1,
                "k0": TRAP_K0,
                "eK": 0.39,
                "p0": 1e13,
                "eP": 1.0,
            },
        ],
        "sources": [
            {
                "id": 1,
                "kind": "particle",
                "name": "implantation",
                "volumeId": 1,
                "speciesId": 1,
                "value": {"kind": "callable", "args": ["x", "t"], "expr": _source_expression()},
            }
        ],
        "initialConditions": [
            {"id": 1, "kind": "concentration", "volumeId": 1, "speciesId": 1, "value": 0},
            {"id": 2, "kind": "concentration", "volumeId": 1, "speciesId": 2, "value": 0},
            {"id": 3, "kind": "concentration", "volumeId": 1, "speciesId": 3, "value": 0},
        ],
        "temperature": [
            {
                "id": 1,
                "kind": "expression",
                "args": ["t"],
                "expr": f"300 if t <= {START_TDS} else 300 + 8 * (t - {START_TDS})",
            }
        ],
        "settings": {
            "transient": True,
            "finalTime": FINAL_TIME,
            "atol": 1e-10,
            "rtol": 1e-10,
            "maxIterations": 30,
            "elementDegree": 1,
            "stepsize": {
                "initialValue": 0.5,
                "growthFactor": 1.1,
                "cutbackFactor": 0.9,
                "targetNbIterations": 4,
                "maxStepsize": 0.5,
                "milestones": list(PROFILE_TIMES),
            },
        },
        "boundaryConditions": [
            {
                "id": 1,
                "kind": "fixed-concentration",
                "subdomainId": 1,
                "speciesId": 1,
                "value": 0,
            },
            {
                "id": 2,
                "kind": "fixed-concentration",
                "subdomainId": 2,
                "speciesId": 1,
                "value": 0,
            },
        ],
        "exports": [
            {
                "id": 1,
                "kind": "TotalVolume",
                "speciesId": 1,
                "volumeId": 1,
                "filename": "mobile_H_inventory.csv",
            },
            {
                "id": 2,
                "kind": "TotalVolume",
                "speciesId": 2,
                "volumeId": 1,
                "filename": "trapped_H1_inventory.csv",
            },
            {
                "id": 3,
                "kind": "TotalVolume",
                "speciesId": 3,
                "volumeId": 1,
                "filename": "trapped_H2_inventory.csv",
            },
            {
                "id": 4,
                "kind": "SurfaceFlux",
                "speciesId": 1,
                "surfaceId": 1,
                "filename": "left_flux.csv",
            },
            {
                "id": 5,
                "kind": "SurfaceFlux",
                "speciesId": 1,
                "surfaceId": 2,
                "filename": "right_flux.csv",
            },
            {
                "id": 6,
                "kind": "Profile1D",
                "speciesId": 1,
                "subdomainId": 1,
                "times": list(PROFILE_TIMES),
            },
            {
                "id": 7,
                "kind": "Profile1D",
                "speciesId": 2,
                "subdomainId": 1,
                "times": list(PROFILE_TIMES),
            },
            {
                "id": 8,
                "kind": "Profile1D",
                "speciesId": 3,
                "subdomainId": 1,
                "times": list(PROFILE_TIMES),
            },
        ],
    }


def _read_series(path: Path) -> list[float]:
    """Second column of a FESTIM CSV export (all values finite)."""
    with path.open(newline="", encoding="utf-8") as handle:
        rows = list(csv.reader(handle))
    values = [float(row[1]) for row in rows[1:] if len(row) >= 2]
    assert values, f"{path.name} must contain samples"
    assert all(math.isfinite(value) for value in values), f"{path.name} must be finite"
    return values


def test_tds_generated_model_e2e(tmp_path: Path) -> None:
    """The generated TDS script runs; inventories, fluxes, and profiles are checked."""
    _require_profile()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")
    pytest.importorskip("mpi4py", reason="mpi4py is not installed in this environment")
    import festim_service
    import numpy as np

    state = _tds_state()
    assert len(state["mesh"][0]["vertices"]) == VERTEX_COUNT

    validated = festim_service.validate_case({"state": state})
    assert validated["success"] is True
    assert validated["valid"] is True, validated["findings"]

    generated = festim_service.generate_model_py({"state": state})
    assert generated["success"] is True
    model_py = str(generated["modelPy"])
    assert "F.ImplicitSpecies(" in model_py
    assert model_py.count("F.ArrheniusReaction(") == 2
    assert "F.ParticleSource(value=lambda x, t: ufl.conditional(" in model_py
    assert "temperature = lambda t: 300 if t <= 450" in model_py

    script_path = tmp_path / "model.py"
    script_path.write_text(model_py, encoding="utf-8")

    import runpy

    cwd = os.getcwd()
    os.chdir(tmp_path)
    try:
        executed = runpy.run_path(str(script_path), run_name="__main__")
    finally:
        os.chdir(cwd)

    inventories = {}
    for name in ("mobile_H_inventory.csv", "trapped_H1_inventory.csv", "trapped_H2_inventory.csv"):
        path = tmp_path / name
        assert path.is_file(), f"{name} must be written"
        values = _read_series(path)
        assert max(values) > 0, f"{name} must be positive during the implant"
        inventories[name] = values
    assert max(inventories["trapped_H1_inventory.csv"]) > max(
        inventories["trapped_H2_inventory.csv"]
    )

    for name in ("left_flux.csv", "right_flux.csv"):
        path = tmp_path / name
        assert path.is_file(), f"{name} must be written"
        assert max(_read_series(path)) > 0

    profile_exports = executed["exports"][5:]
    assert len(profile_exports) == 3
    for export, label in zip(profile_exports, ("H", "trapped_H1", "trapped_H2"), strict=True):
        assert [float(time) for time in export.t] == [400.0, 450.0, 500.0]
        assert len(export.x) == VERTEX_COUNT
        assert len(export.data) == 3
        for data in export.data:
            array = np.asarray(data)
            assert array.shape == (VERTEX_COUNT,)
            assert np.isfinite(array).all(), f"{label} profile must be finite"
        assert max(float(np.max(data)) for data in export.data) > 0
