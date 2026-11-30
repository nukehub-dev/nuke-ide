#!/usr/bin/env python3
# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
"""End-to-end: the 2D heat-transfer starter runs and writes a temperature field.

The state mirrors the shipped heat-transfer template: the bundled unit-square
XDMF pair, a callable thermal conductivity, a volumetric heat source, one
fixed-temperature left side, convective top/bottom heat fluxes, and an incoming
heat flux on the right. The generated heat script is executed and
``temperature.vtkhdf`` must hold a finite, plausible temperature field.

Gates:
    NUKE_TEST_PYTHON    Full-dependency Python environment.
    NUKE_E2E_FESTIM     Set to ``1`` to enable FESTIM end-to-end runs.

Skips cleanly in the minimal profile (pytest + numpy only).
"""

from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.e2e

_PYTHON_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "python")
_PYTHON_DIR = os.path.abspath(_PYTHON_DIR)
if _PYTHON_DIR not in sys.path:
    sys.path.insert(0, _PYTHON_DIR)

_RESOURCE_DIR = os.path.abspath(
    os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "..", "..", "resources", "unit-square-2d"
    )
)
MESH_DIRECTORY = "festim-meshes/unit-square-2d"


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


def _heat_transfer_state() -> dict:
    """State mirroring the shipped 2D heat-transfer template defaults."""
    return {
        "metadata": {"name": "2D heat transfer — unit square"},
        "mesh": [
            {
                "id": 1,
                "kind": "xdmf",
                "coordinateSystem": "cartesian",
                "meshDimension": 2,
                "volumeFile": f"{MESH_DIRECTORY}/volume.xdmf",
                "facetFile": f"{MESH_DIRECTORY}/facet.xdmf",
                "meshName": "Grid",
                "volumeMeshtagsName": "Grid",
                "surfaceMeshtagsName": "Grid",
            }
        ],
        "materials": [
            {
                "id": 1,
                "name": "Steel-like",
                "d0": 4.1e-7,
                "eD": 0.39,
                "thermalConductivity": {
                    "kind": "callable",
                    "args": ["T"],
                    "expr": "3 + 0.1 * T",
                },
            }
        ],
        "subdomains": [
            {"id": 1, "kind": "volume", "name": "domain", "materialId": 1},
            {"id": 1, "kind": "surface", "name": "bottom"},
            {"id": 2, "kind": "surface", "name": "top"},
            {"id": 3, "kind": "surface", "name": "left"},
            {"id": 4, "kind": "surface", "name": "right"},
        ],
        "species": [],
        "sources": [
            {
                "id": 1,
                "kind": "heat",
                "volumeId": 1,
                "value": {"kind": "callable", "args": ["x"], "expr": "1 + 0.1 * x[0]"},
            }
        ],
        "initialConditions": [],
        "boundaryConditions": [
            {
                "id": 1,
                "kind": "fixed-temperature",
                "subdomainId": 3,
                "value": {
                    "kind": "callable",
                    "args": ["x"],
                    "expr": "350 + 20 * ufl.cos(x[0]) * ufl.sin(x[1])",
                },
            },
            {
                "id": 2,
                "kind": "heat-flux",
                "subdomainId": 1,
                "value": {
                    "kind": "callable",
                    "args": ["x", "T"],
                    "expr": "(100 * x[0]) * (300 + 3 * x[1] - T)",
                },
            },
            {
                "id": 3,
                "kind": "heat-flux",
                "subdomainId": 2,
                "value": {
                    "kind": "callable",
                    "args": ["x", "T"],
                    "expr": "(100 * x[0]) * (300 + 3 * x[1] - T)",
                },
            },
            {
                "id": 4,
                "kind": "heat-flux",
                "subdomainId": 4,
                "value": {
                    "kind": "callable",
                    "args": ["x"],
                    "expr": "10 + 3 * ufl.cos(x[0]) + ufl.sin(x[1])",
                },
            },
        ],
        "temperature": [],
        "settings": {
            "atol": 1e10,
            "rtol": 1e-10,
            "maxIterations": 30,
            "transient": False,
            "elementDegree": 1,
        },
        "exports": [
            {
                "id": 1,
                "kind": "TemperatureExport",
                "filename": "temperature.vtkhdf",
                "format": "vtkhdf",
            }
        ],
        "heatProblem": [
            {
                "id": 1,
                "name": "Steady conduction",
                "transient": False,
                "handoff": False,
                "settings": {
                    "atol": 1e-9,
                    "rtol": 1e-9,
                    "maxIterations": 10,
                    "transient": False,
                    "elementDegree": 1,
                },
            }
        ],
        "coupledProblem": [],
    }


def _copy_mesh(target: Path) -> None:
    mesh_dir = target / MESH_DIRECTORY
    mesh_dir.mkdir(parents=True, exist_ok=True)
    for name in ("volume.xdmf", "volume.h5", "facet.xdmf", "facet.h5"):
        shutil.copyfile(os.path.join(_RESOURCE_DIR, name), mesh_dir / name)


def test_heat_transfer_generated_model_e2e(tmp_path: Path) -> None:
    """The generated 2D heat model runs and writes a plausible temperature field."""
    _require_profile()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")
    pytest.importorskip("h5py", reason="h5py is not installed in this environment")
    import festim_service
    import h5py
    import numpy as np

    state = _heat_transfer_state()
    validated = festim_service.validate_case({"state": state})
    assert validated["success"] is True
    assert validated["valid"] is True, validated["findings"]
    assert festim_service._is_heat_only(state) is True

    generated = festim_service.generate_model_py({"state": state})
    assert generated["success"] is True
    assert generated["files"] == ["model.py"]
    model_py = str(generated["modelPy"])
    assert "F.HeatTransferProblem(" in model_py
    assert "HydrogenTransportProblem" not in model_py
    assert "thermal_conductivity=lambda T: 3 + 0.1 * T" in model_py
    assert "F.HeatSource(value=lambda x: 1 + 0.1 * x[0]" in model_py
    assert model_py.count("F.HeatFluxBC(") == 3
    assert "F.TemperatureExport(filename='temperature.vtkhdf', format='vtkhdf')" in model_py

    _copy_mesh(tmp_path)
    script_path = tmp_path / "model.py"
    script_path.write_text(model_py, encoding="utf-8")

    import runpy

    cwd = os.getcwd()
    os.chdir(tmp_path)
    try:
        runpy.run_path(str(script_path), run_name="__main__")
    finally:
        os.chdir(cwd)

    field_path = tmp_path / "temperature.vtkhdf"
    assert field_path.is_file(), "temperature.vtkhdf must be written"
    with h5py.File(field_path, "r") as handle:
        values = np.asarray(handle["VTKHDF/mesh/PointData/f"]).ravel()
    assert values.size > 0
    assert np.isfinite(values).all(), "temperature field must be finite"
    assert 250.0 < float(np.min(values)), (
        f"temperature below the workshop range: {float(np.min(values))}"
    )
    assert float(np.max(values)) < 500.0, (
        f"temperature above the workshop range: {float(np.max(values))}"
    )
    assert float(np.max(values)) > float(np.min(values))
