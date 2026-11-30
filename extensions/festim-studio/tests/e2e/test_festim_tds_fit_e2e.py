#!/usr/bin/env python3
# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
"""End-to-end: recover known TDS trap parameters from a synthetic measured curve.

Builds a compact two-trap 1D tungsten case (the TDS template physics with a
shorter implant/ramp window), runs it at known values, treats the first trap
inventory as the measured TDS series, and fits the first trap density and
detrapping energy with a small evaluation budget.

Gates (all optional; the test skips cleanly without them):
    NUKE_TEST_PYTHON    Full-dependency Python environment.
    NUKE_E2E_FESTIM     Set to ``1`` to enable FESTIM end-to-end runs.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.e2e

_PYTHON_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "python")
_PYTHON_DIR = os.path.abspath(_PYTHON_DIR)
if _PYTHON_DIR not in sys.path:
    sys.path.insert(0, _PYTHON_DIR)


def _require_profile() -> None:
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


AVOGADRO = 6.02214076e23
W_ATOM_DENSITY = 6.3e28 / AVOGADRO
INCIDENT_FLUX = 2.5e19 / AVOGADRO
IMPLANT_RANGE = 4.5e-9
IMPLANT_WIDTH = 2.5e-9
THICKNESS = 20e-6
IMPLANT_TIME = 40.0
START_TDS = 45.0
FINAL_TIME = 60.0
RAMP_RATE = 30.0
TRAP_K0 = 4.1e-7 / ((1.1e-10) ** 2 * 6 * W_ATOM_DENSITY)
TRUTH_N = 1.1e-3 * W_ATOM_DENSITY
TRUTH_EP = 0.84
INITIAL_N = 1.3e-3 * W_ATOM_DENSITY
INITIAL_EP = 0.87


def _vertices() -> list[float]:
    first = [30e-9 * index / 29 for index in range(30)]
    middle = [30e-9 + (3e-6 - 30e-9) * index / 25 for index in range(1, 26)]
    last = [3e-6 + (THICKNESS - 3e-6) * index / 25 for index in range(1, 26)]
    vertices = first + middle + last
    vertices[0] = 0.0
    vertices[-1] = THICKNESS
    return vertices


def _source_expression() -> str:
    return (
        f"ufl.conditional(t <= {IMPLANT_TIME}, {INCIDENT_FLUX!r}, 0)"
        f" * (1 / ({IMPLANT_WIDTH!r} * ufl.sqrt(2 * ufl.pi)))"
        f" * ufl.exp(-0.5 * ((x[0] - {IMPLANT_RANGE!r}) / {IMPLANT_WIDTH!r}) ** 2)"
    )


def _small_tds_state(trap_n: float, detrap_energy: float) -> dict:
    """Compact TDS case: a 30 K/s ramp reaches the first trap's desorption peak."""
    return {
        "metadata": {"name": "Small TDS fit case"},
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
            {"id": 4, "name": "empty_trap1", "n": trap_n, "others": [2]},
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
                "eP": detrap_energy,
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
                "expr": f"300 if t <= {START_TDS} else 300 + {RAMP_RATE} * (t - {START_TDS})",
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
            },
        },
        "boundaryConditions": [
            {"id": 1, "kind": "fixed-concentration", "subdomainId": 1, "speciesId": 1, "value": 0},
            {"id": 2, "kind": "fixed-concentration", "subdomainId": 2, "speciesId": 1, "value": 0},
        ],
        "exports": [
            {
                "id": 1,
                "kind": "SurfaceFlux",
                "speciesId": 1,
                "surfaceId": 2,
                "filename": "right_flux.csv",
            },
            {
                "id": 2,
                "kind": "TotalVolume",
                "speciesId": 2,
                "volumeId": 1,
                "filename": "trapped_H1.csv",
            },
        ],
    }


def test_tds_fit_recovers_known_parameters(tmp_path: Path) -> None:
    """Generate a synthetic measurement, fit n/E_p, and check the recovery."""
    _require_profile()
    pytest.importorskip("scipy", reason="scipy is not installed in this environment")
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")
    pytest.importorskip("mpi4py", reason="mpi4py is not installed in this environment")
    import tds_fitting

    truth = _small_tds_state(TRUTH_N, TRUTH_EP)
    forward_dir = tmp_path / "truth"
    forward_dir.mkdir()
    tds_fitting.run_generated_model(truth, forward_dir)
    measured_rows = (forward_dir / "trapped_H1.csv").read_text(encoding="utf-8").splitlines()
    assert measured_rows, "the synthetic TDS run must write the target CSV"
    # The measured series starts at the ramp so the objective never compares
    # the flat implant hold against the desorption peak.
    measured = ["t,flux"]
    measured.extend(line for line in measured_rows[1:] if float(line.split(",")[0]) >= 35.0)
    assert len(measured) > 10
    assert max(float(line.split(",")[1]) for line in measured[1:]) > 0

    initial = _small_tds_state(INITIAL_N, INITIAL_EP)
    initial_snapshot = str(initial)
    result = tds_fitting.fit_case(
        {
            "state": initial,
            "outputDirectory": str(tmp_path),
            "targetFilename": "trapped_H1.csv",
            "measuredCsv": "\n".join(measured) + "\n",
            "mode": "time",
            "objective": "rmse",
            "maxEvaluations": 24,
            "maxSeconds": 900,
            "parameters": [
                {
                    "path": "implicitSpecies.4.n",
                    "initial": INITIAL_N,
                    "min": 0.5e-3 * W_ATOM_DENSITY,
                    "max": 2.0e-3 * W_ATOM_DENSITY,
                    "fit": True,
                },
                {
                    "path": "reactions.1.eP",
                    "initial": INITIAL_EP,
                    "min": 0.70,
                    "max": 1.0,
                    "fit": True,
                },
            ],
        }
    )

    assert result["success"] is True, result
    assert result["bestObjective"] < result["initialObjective"]
    values = {row["path"]: row["best"] for row in result["parameters"]}
    recovered_n = float(values["implicitSpecies.4.n"])
    recovered_ep = float(values["reactions.1.eP"])
    assert recovered_n == pytest.approx(TRUTH_N, rel=0.20)
    assert recovered_ep == pytest.approx(TRUTH_EP, abs=0.05)
    assert len(result["history"]) >= 8
    assert str(initial) == initial_snapshot, "fitting must not mutate the input state"

    artifacts = result["artifacts"]
    assert Path(artifacts["bestCsv"]).is_file()
    assert Path(artifacts["historyJson"]).is_file()
    assert Path(artifacts["report"]).is_file()
    assert str(tmp_path) not in result["report"]
