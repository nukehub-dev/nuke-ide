#!/usr/bin/env python3
# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
"""End-to-end: the 2D microstructure starter runs and writes a field.

The state mirrors the shipped microstructure-2d template: the bundled
six-grain Voronoi XDMF pair with `grain` (1) and `grain_boundary` (2) volume
tags, two placeholder materials, one mobile H species, fixed concentrations
0 on the left and 1 on the right, and a steady solve. The generated script is
executed and ``hydrogen.vtkhdf`` must hold a finite concentration field that
recovers both boundary values.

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
        os.path.dirname(os.path.abspath(__file__)), "..", "..", "resources", "microstructure-2d"
    )
)
MESH_DIRECTORY = "festim-meshes/microstructure-2d"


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


def _microstructure_state() -> dict:
    """State mirroring the shipped Microstructure 2D template defaults."""
    return {
        "metadata": {"name": "Microstructure 2D — grains and grain boundaries"},
        "mesh": [
            {
                "id": 1,
                "kind": "xdmf",
                "name": "2D Voronoi microstructure",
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
            {"id": 1, "name": "grain", "d0": 1e-7, "eD": 0.5},
            {"id": 2, "name": "grain boundary", "d0": 1e-6, "eD": 0.4},
        ],
        "subdomains": [
            {"id": 1, "kind": "volume", "name": "grain", "materialId": 1},
            {"id": 2, "kind": "volume", "name": "grain_boundary", "materialId": 2},
            {"id": 1, "kind": "surface", "name": "left"},
            {"id": 2, "kind": "surface", "name": "right"},
        ],
        "species": [{"id": 1, "name": "H", "mobile": True}],
        "sources": [],
        "initialConditions": [],
        "boundaryConditions": [
            {"id": 1, "kind": "fixed-concentration", "subdomainId": 1, "speciesId": 1, "value": 0},
            {"id": 2, "kind": "fixed-concentration", "subdomainId": 2, "speciesId": 1, "value": 1},
        ],
        "temperature": [{"id": 1, "kind": "constant", "value": 500.0}],
        "settings": {
            "atol": 1e-10,
            "rtol": 1e-10,
            "maxIterations": 30,
            "transient": False,
            "elementDegree": 1,
        },
        "exports": [
            {
                "id": 1,
                "kind": "SpeciesExport",
                "speciesId": 1,
                "filename": "hydrogen.vtkhdf",
                "format": "vtkhdf",
            },
            {
                "id": 2,
                "kind": "TotalVolume",
                "speciesId": 1,
                "volumeId": 1,
                "filename": "grain_inventory.csv",
            },
            {
                "id": 3,
                "kind": "TotalVolume",
                "speciesId": 1,
                "volumeId": 2,
                "filename": "grain_boundary_inventory.csv",
            },
        ],
        "heatProblem": [],
        "coupledProblem": [],
    }


def _copy_mesh(target: Path) -> None:
    mesh_dir = target / MESH_DIRECTORY
    mesh_dir.mkdir(parents=True, exist_ok=True)
    for name in ("volume.xdmf", "volume.h5", "facet.xdmf", "facet.h5"):
        shutil.copyfile(os.path.join(_RESOURCE_DIR, name), mesh_dir / name)


def test_microstructure_generated_model_e2e(tmp_path: Path) -> None:
    """The generated 2D microstructure case runs and recovers both fixed sides."""
    _require_profile()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")
    pytest.importorskip("h5py", reason="h5py is not installed in this environment")
    import festim_service
    import h5py
    import numpy as np

    state = _microstructure_state()
    validated = festim_service.validate_case({"state": state})
    assert validated["success"] is True
    assert validated["valid"] is True, validated["findings"]

    generated = festim_service.generate_model_py({"state": state})
    assert generated["success"] is True
    model_py = str(generated["modelPy"])
    assert f"volume_file='{MESH_DIRECTORY}/volume.xdmf'" in model_py
    assert f"facet_file='{MESH_DIRECTORY}/facet.xdmf'" in model_py
    assert "F.VolumeSubdomain(id=1, material=None" in model_py
    assert "F.VolumeSubdomain(id=2, material=None" in model_py
    assert "vol_1.material = mat_1" in model_py
    assert "vol_2.material = mat_2" in model_py
    assert "F.FixedConcentrationBC(subdomain=surf_1, value=0, species=H)" in model_py
    assert "F.FixedConcentrationBC(subdomain=surf_2, value=1, species=H)" in model_py
    assert "F.Interface(" not in model_py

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

    field_path = tmp_path / "hydrogen.vtkhdf"
    assert field_path.is_file(), "hydrogen.vtkhdf must be written"
    with h5py.File(field_path, "r") as handle:
        values = np.asarray(handle["VTKHDF/mesh/PointData/H"]).ravel()
        points = np.asarray(handle["VTKHDF/mesh/Points"])
    assert values.size > 0
    assert np.isfinite(values).all(), "concentration field must be finite"
    assert float(np.max(values)) > 0.999, "the fixed-concentration right side must reach the field"
    assert float(np.min(values)) > -1e-8, "concentration must stay non-negative"

    # The fixed sides are exact nodal values: 0 on x = 0 and 1 on x = 1.
    x = points[:, 0]
    left = np.isclose(x, 0.0, atol=1e-12)
    right = np.isclose(x, 1.0, atol=1e-12)
    assert left.sum() > 0 and right.sum() > 0
    assert float(np.max(np.abs(values[left]))) < 1e-8
    assert float(np.min(values[right])) > 1.0 - 1e-8

    for filename in ("grain_inventory.csv", "grain_boundary_inventory.csv"):
        csv_path = tmp_path / filename
        assert csv_path.is_file(), f"{filename} must be written"
        rows = csv_path.read_text(encoding="utf-8").strip().splitlines()
        assert len(rows) >= 2
        volume = float(rows[-1].split(",")[-1])
        assert np.isfinite(volume) and volume > 0
