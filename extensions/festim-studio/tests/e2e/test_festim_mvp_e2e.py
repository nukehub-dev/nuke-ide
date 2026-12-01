#!/usr/bin/env python3
"""End-to-end: generated 1D permeation model runs and produces results.

Shape mirrors test_1_mobile_1_trap_MMS_transient style 1D MMS checks, but as a
serial 1D permeation case generated from the project state: the generated
``model.py`` is executed, the inventory CSV must exist, the species field must
be L2-close to the linear steady profile, and the vtkhdf field must carry the
species PointData.

Gates:
    NUKE_TEST_PYTHON    Full-dependency Python environment.
    NUKE_E2E_FESTIM     Set to ``1`` to enable FESTIM end-to-end runs.

Skips cleanly in the minimal profile (pytest + numpy only). OPENMC cross
sections are not needed for this test.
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


def _error_l2(u_computed, u_exact, degree_raise=3):
    """L2 error of a computed field against an exact callable (Lagrange P1+)."""
    import mpi4py.MPI as MPI
    import numpy as np
    import ufl
    from dolfinx import fem

    degree = u_computed.function_space.ufl_element().degree
    family = u_computed.function_space.ufl_element().family_name
    mesh = u_computed.function_space.mesh
    space = fem.functionspace(mesh, (family, degree + degree_raise))
    approx = fem.Function(space)
    approx.interpolate(u_computed)
    exact_space_fn = fem.Function(space)
    if isinstance(u_exact, ufl.core.expr.Expr):
        expr = fem.Expression(u_exact, space.element.interpolation_points)
        exact_space_fn.interpolate(expr)
    else:
        exact_space_fn.interpolate(u_exact)
    err_fn = fem.Function(space)
    err_fn.x.array[:] = approx.x.array - exact_space_fn.x.array
    error = fem.form(ufl.inner(err_fn, err_fn) * ufl.dx)
    error_local = fem.assemble_scalar(error)
    error_global = mesh.comm.allreduce(error_local, op=MPI.SUM)
    return float(np.sqrt(error_global))


def _permeation_state(tmp_path: Path) -> dict:
    import numpy as np

    vertices = [float(value) for value in np.linspace(0, 1, 101)]
    return {
        "mesh": [
            {"id": 1, "kind": "mesh1d", "coordinateSystem": "cartesian", "vertices": vertices}
        ],
        "subdomains": [
            {"id": 1, "kind": "volume", "borders": [0, 1], "material": "W"},
            {"id": 2, "kind": "surface", "x": 0},
            {"id": 3, "kind": "surface", "x": 1},
        ],
        "materials": [{"id": 1, "name": "W", "d0": 1.0, "eD": 0.0}],
        "species": [{"id": 1, "name": "H", "mobile": True}],
        "sources": [],
        "boundaryConditions": [
            {
                "id": 1,
                "kind": "fixed-concentration",
                "subdomainId": 2,
                "value": 1.0,
                "speciesId": 1,
            },
            {
                "id": 2,
                "kind": "fixed-concentration",
                "subdomainId": 3,
                "value": 0.0,
                "speciesId": 1,
            },
        ],
        "temperature": [{"id": 1, "kind": "constant", "value": 500}],
        "settings": {
            "atol": 1e-12,
            "rtol": 1e-12,
            "maxIterations": 30,
            "transient": False,
            "elementDegree": 1,
            "stepsize": {"initialValue": 1.0},
        },
        "exports": [
            {"id": 1, "kind": "total-volume", "filename": str(tmp_path / "inventory.csv")},
            {"id": 2, "kind": "species-export", "filename": str(tmp_path / "field.vtkhdf")},
        ],
    }


def test_1d_permeation_generated_model_e2e(tmp_path: Path) -> None:
    """Generated 1D permeation script runs; L2, CSV, and VTKHDF are checked."""
    _require_profile()
    festim = pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")
    pytest.importorskip("h5py", reason="h5py is not installed in this environment")
    pytest.importorskip("mpi4py", reason="mpi4py is not installed in this environment")
    import festim_service

    state = _permeation_state(tmp_path)
    generated = festim_service.generate_model_py({"state": state})
    assert generated["success"] is True
    model_py = str(generated["modelPy"])
    assert "Mesh1D" in model_py
    assert "HydrogenTransportProblem" in model_py
    assert "initialise" in model_py
    assert "run" in model_py

    script_path = tmp_path / "model.py"
    script_path.write_text(model_py, encoding="utf-8")

    import runpy

    cwd = os.getcwd()
    os.chdir(tmp_path)
    try:
        executed = runpy.run_path(str(script_path), run_name="__main__")
    finally:
        os.chdir(cwd)

    csv_path = tmp_path / "inventory.csv"
    assert csv_path.is_file()
    assert csv_path.stat().st_size > 0
    header = csv_path.read_text(encoding="utf-8").splitlines()[0]
    assert "t(s)" in header

    species = None
    for value in executed.values():
        if isinstance(value, festim.Species) and getattr(value, "name", None) == "H":
            species = value
            break
    assert species is not None
    assert species.post_processing_solution is not None

    def exact(x):
        return 1.0 - x[0]

    l2_error = _error_l2(species.post_processing_solution, exact)
    # Shape mirrors test_1_mobile_1_trap_MMS_transient; tolerance 5e-4 as used there.
    assert l2_error < 5e-4

    vtkhdf_path = tmp_path / "field.vtkhdf"
    assert vtkhdf_path.is_file()
    assert vtkhdf_path.stat().st_size > 0
    import h5py

    found_point_data: list[str] = []

    def _visit(name: str, _obj) -> None:
        if "PointData" in name and name.rstrip("/").endswith("/H"):
            found_point_data.append(name)

    with h5py.File(vtkhdf_path, "r") as handle:
        handle.visititems(_visit)
    assert found_point_data, "VTKHDF PointData must contain the H species key"
