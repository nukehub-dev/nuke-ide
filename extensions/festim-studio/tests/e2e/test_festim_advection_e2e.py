#!/usr/bin/env python3
# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
"""End-to-end: the 2D advection-diffusion starter runs and writes a field.

The state mirrors the shipped advection-diffusion template: the bundled
unit-square XDMF pair, a mobile H species, a fixed-concentration inlet on the
left, zero top/bottom boundaries, an outflow on the right, and a constant +x
velocity built as a ``fem.Function`` by the generated helper. The generated
script is executed and ``hydrogen.vtkhdf`` must hold a finite concentration
field.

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


def _advection_state() -> dict:
    """State mirroring the shipped 2D advection-diffusion template defaults."""
    return {
        "metadata": {"name": "2D advection-diffusion — unit square"},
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
        "materials": [{"id": 1, "name": "Diffusion medium", "d0": 1.0, "eD": 0.0}],
        "subdomains": [
            {"id": 1, "kind": "volume", "name": "domain", "materialId": 1},
            {"id": 1, "kind": "surface", "name": "bottom"},
            {"id": 2, "kind": "surface", "name": "top"},
            {"id": 3, "kind": "surface", "name": "left"},
            {"id": 4, "kind": "surface", "name": "right"},
        ],
        "species": [{"id": 1, "name": "H", "mobile": True}],
        "sources": [],
        "initialConditions": [],
        "boundaryConditions": [
            {"id": 1, "kind": "fixed-concentration", "subdomainId": 1, "speciesId": 1, "value": 0},
            {"id": 2, "kind": "fixed-concentration", "subdomainId": 2, "speciesId": 1, "value": 0},
            {"id": 3, "kind": "fixed-concentration", "subdomainId": 3, "speciesId": 1, "value": 1},
            {"id": 4, "kind": "outflow", "subdomainId": 4, "speciesId": 1},
        ],
        "driftTerms": [
            {
                "id": 1,
                "kind": "advection",
                "name": "constant velocity",
                "speciesId": 1,
                "subdomainId": 1,
                "velocity": {"kind": "callable-t", "args": ["t"], "expr": "[0.001, 0.0]"},
                "velocityMagnitude": 0.001,
            }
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
            }
        ],
        "heatProblem": [],
        "coupledProblem": [],
    }


def _copy_mesh(target: Path) -> None:
    mesh_dir = target / MESH_DIRECTORY
    mesh_dir.mkdir(parents=True, exist_ok=True)
    for name in ("volume.xdmf", "volume.h5", "facet.xdmf", "facet.h5"):
        shutil.copyfile(os.path.join(_RESOURCE_DIR, name), mesh_dir / name)


def _write_velocity_checkpoint(workspace: Path) -> None:
    """Write a P1 parabolic velocity checkpoint on the copied unit-square mesh."""
    import basix.ufl
    import dolfinx.fem
    import festim as F
    import io4dolfinx
    import numpy as np

    mesh_dir = workspace / MESH_DIRECTORY
    mesh = F.MeshFromXDMF(
        volume_file=str(mesh_dir / "volume.xdmf"),
        facet_file=str(mesh_dir / "facet.xdmf"),
        mesh_name="Grid",
        volume_meshtags_name="Grid",
        surface_meshtags_name="Grid",
    )
    element = basix.ufl.element(
        "Lagrange",
        mesh.mesh.topology.cell_name(),
        1,
        shape=(mesh.mesh.geometry.dim,),
    )
    space = dolfinx.fem.functionspace(mesh.mesh, element)
    velocity = dolfinx.fem.Function(space, name="parabolic_velocity")
    velocity.interpolate(
        lambda x: np.vstack(
            (
                -4.0 * 0.001 * x[1] * (x[1] - 1.0),
                np.zeros_like(x[1]),
            )
        )
    )
    checkpoint = workspace / "velocity.h5"
    io4dolfinx.write_mesh(
        str(checkpoint), mesh.mesh, backend="h5py", mode=io4dolfinx.FileMode.write
    )
    io4dolfinx.write_function(
        str(checkpoint),
        velocity,
        time=0.0,
        name="parabolic_velocity",
        backend="h5py",
        mode=io4dolfinx.FileMode.append,
    )


def test_advection_uploaded_velocity_checkpoint_e2e(tmp_path: Path) -> None:
    """An uploaded fem.Function velocity is read on the model mesh and runs."""
    _require_profile()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")
    pytest.importorskip("h5py", reason="h5py is not installed in this environment")
    pytest.importorskip("io4dolfinx", reason="io4dolfinx is not installed in this environment")
    import festim_service
    import h5py
    import numpy as np

    _copy_mesh(tmp_path)
    _write_velocity_checkpoint(tmp_path)

    state = _advection_state()
    state["driftTerms"][0]["velocity"] = {
        "kind": "fem-function",
        "filename": "velocity.h5",
        "checkpoint": {
            "filename": "velocity.h5",
            "name": "parabolic_velocity",
            "timestamp": 0.0,
            "backend": "h5py",
            "family": "P",
            "order": 1,
            "meshId": 1,
        },
    }
    validated = festim_service.validate_case({"state": state})
    assert validated["success"] is True
    assert validated["valid"] is True, validated["findings"]

    generated = festim_service.generate_model_py({"state": state})
    assert generated["success"] is True
    model_py = str(generated["modelPy"])
    assert "def _festim_velocity_from_checkpoint(" in model_py
    assert (
        "_festim_velocity_from_checkpoint(mesh.mesh, 'velocity.h5', 'parabolic_velocity'"
        in model_py
    )
    assert "F.AdvectionTerm(velocity=_festim_velocity_from_checkpoint(" in model_py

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
    assert values.size > 0
    assert np.isfinite(values).all(), "concentration field must be finite"
    assert float(np.max(values)) > 0.9, "the fixed-concentration inlet must reach the field"
    assert float(np.min(values)) > -1e-8, "concentration must stay non-negative"


def test_advection_diffusion_generated_model_e2e(tmp_path: Path) -> None:
    """The generated 2D advection case runs and writes a finite concentration field."""
    _require_profile()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")
    pytest.importorskip("h5py", reason="h5py is not installed in this environment")
    import festim_service
    import h5py
    import numpy as np

    state = _advection_state()
    validated = festim_service.validate_case({"state": state})
    assert validated["success"] is True
    assert validated["valid"] is True, validated["findings"]

    generated = festim_service.generate_model_py({"state": state})
    assert generated["success"] is True
    model_py = str(generated["modelPy"])
    assert "def _festim_constant_velocity(dx_mesh, values):" in model_py
    assert "F.AdvectionTerm(velocity=lambda t: _festim_constant_velocity(" in model_py
    assert "F.OutflowBC(subdomain=surf_4, species=H)" in model_py
    assert "F.HeatTransferProblem(" not in model_py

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
    assert values.size > 0
    assert np.isfinite(values).all(), "concentration field must be finite"
    assert float(np.max(values)) > 0.9, "the fixed-concentration inlet must reach the field"
    # The outflow lets the species leave; no boundary layer should undershoot
    # below zero beyond solver round-off.
    assert float(np.min(values)) > -1e-8, "concentration must stay non-negative"


def test_parabolic_advection_generated_model_e2e(tmp_path: Path) -> None:
    """The parabolic spatial velocity model runs and keeps the field in [0, 1]."""
    _require_profile()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")
    pytest.importorskip("h5py", reason="h5py is not installed in this environment")
    import festim_service
    import h5py
    import numpy as np

    state = _advection_state()
    state["driftTerms"] = [
        {
            "id": 1,
            "kind": "advection",
            "name": "parabolic channel velocity",
            "speciesId": 1,
            "subdomainId": 1,
            "velocity": {
                "kind": "expression",
                "args": ["x"],
                "components": ["-4 * 0.001 * x[1] * (x[1] - 1)", "0.0"],
            },
            "velocityMagnitude": 0.001,
        }
    ]
    validated = festim_service.validate_case({"state": state})
    assert validated["success"] is True
    assert validated["valid"] is True, validated["findings"]

    generated = festim_service.generate_model_py({"state": state})
    assert generated["success"] is True
    model_py = str(generated["modelPy"])
    assert "import basix" in model_py
    assert "import dolfinx.fem" in model_py
    assert (
        "velocity_space = dolfinx.fem.functionspace(mesh.mesh, "
        'basix.ufl.element("Lagrange", mesh.mesh.topology.cell_name(), 2, '
        "shape=(mesh.mesh.geometry.dim,)))" in model_py
    )
    assert "velocity.interpolate(lambda x: np.array([np.broadcast_to(component, " in model_py
    assert "x.shape[1]) for component in (-4 * 0.001 * x[1] * (x[1] - 1), 0.0)]))" in model_py
    assert "F.AdvectionTerm(velocity=velocity, subdomain=vol_1, species=H)" in model_py
    assert "_festim_constant_velocity" not in model_py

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
    assert values.size > 0
    assert np.isfinite(values).all(), "concentration field must be finite"
    assert float(np.min(values)) > -1e-8, "concentration must stay non-negative"
    assert float(np.max(values)) < 1.0 + 1e-8, "concentration must stay bounded by the inlet data"
    assert float(np.max(values)) > 0.9, "the fixed-concentration inlet must reach the field"
