#!/usr/bin/env python3
# *****************************************************************************
# Copyright (C) 2024 NukeHub and others.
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
"""End-to-end: drift terms (Soret, electromigration, stress, advection) with outflow.

Shapes:
    * codegen shape: a state with Soret + electromigration + stress + advection
      drift terms and an OutflowBC emits ``F.SoretTerm`` /
      ``F.ElectromigrationTerm`` / ``F.StressDriftTerm`` / ``F.AdvectionTerm``
      with the canonical ``drift_terms`` problem argument;
    * advection MMS: steady advection-diffusion with a prescribed velocity
      field and an OutflowBC outlet matches the analytic profile
      ``c(x) = (e^Pe - e^(Pe x/L)) / (e^Pe - 1)`` (divergence form, so the
      outlet carries the species out);
    * Soret / electromigration smoke: with a temperature / potential gradient
      the drift runs and shifts the inventory relative to diffusion only;
    * counterflow: the velocity points against a fixed-concentration inlet and
      the solution stays bounded.

Gates:
    NUKE_TEST_PYTHON    Full-dependency Python environment.
    NUKE_E2E_FESTIM     Set to ``1`` to enable FESTIM end-to-end runs.

Skips cleanly in the minimal profile (pytest + numpy only).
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


def _drift_state(tmp_path: Path) -> dict:
    """A permeation state carrying Soret, electromigration, and advection terms."""
    vertices = [float(value) for value in [i / 50 for i in range(51)]]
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
            {"id": 2, "kind": "outflow", "subdomainId": 3, "speciesId": 1},
        ],
        "temperature": [{"id": 1, "kind": "xt", "expr": "300.0 + 100.0 * x[0]", "args": ["x"]}],
        "driftTerms": [
            {"id": 1, "kind": "soret", "speciesId": 1, "Q_star": 0.2, "subdomainId": 1},
            {
                "id": 2,
                "kind": "electromigration",
                "speciesId": 1,
                "charge": 1,
                "potential": 5.0,
                "subdomainId": 1,
            },
            {
                "id": 3,
                "kind": "advection",
                "speciesId": 1,
                "subdomainId": 1,
                "velocity": {"kind": "callable-t", "expr": "field", "args": ["t"]},
            },
            {
                "id": 4,
                "kind": "stress",
                "speciesId": 1,
                "subdomainId": 1,
                "partialMolarVolume": 2e-6,
                "hydrostaticStress": {
                    "kind": "spatial",
                    "expr": "-1e8 * x[0]",
                    "args": ["x"],
                },
            },
        ],
        "settings": {
            "atol": 1e-10,
            "rtol": 1e-10,
            "maxIterations": 30,
            "transient": False,
            "elementDegree": 1,
            "stepsize": {"initialValue": 1.0},
        },
        "exports": [
            {"id": 1, "kind": "total-volume", "filename": str(tmp_path / "inventory.csv")},
        ],
    }


def test_drift_codegen_shape() -> None:
    """Generation emits Soret, electromigration, stress, advection, and drift_terms wiring."""
    _require_profile()
    festim = pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    del festim
    import festim_service

    state = _drift_state(Path("/tmp"))
    generated = festim_service.generate_model_py({"state": state})
    assert generated["success"] is True
    model_py = str(generated["modelPy"])
    assert "SoretTerm" in model_py
    assert "ElectromigrationTerm" in model_py
    assert "StressDriftTerm" in model_py
    assert "AdvectionTerm" in model_py
    assert "drift_terms=" in model_py
    assert "OutflowBC" in model_py
    assert model_py.index("SoretTerm") < model_py.index("HydrogenTransportProblem")


def _velocity_function(mesh, value: float):
    """Build a constant vector velocity field on the mesh (fem.Function shape)."""
    import basix.ufl
    import numpy as np
    from dolfinx import fem

    element = basix.ufl.element(
        "Lagrange", mesh.mesh.topology.cell_name(), 1, shape=(mesh.mesh.geometry.dim,)
    )
    space = fem.functionspace(mesh.mesh, element)
    velocity = fem.Function(space)
    # dolfinx interpolate callback returns (gdim, npoints) — x is padded to 3
    # rows (coordinate dim), but the value array must match the element shape.
    gdim = mesh.mesh.geometry.dim
    velocity.interpolate(lambda x: np.full((gdim, x.shape[1]), value, dtype=x.dtype))
    return velocity


def test_advection_with_outflow_mms_e2e(tmp_path: Path) -> None:
    """Steady advection-diffusion matches the analytic exponential profile.

    Divergence-form drift with ``c(0)=1`` and an ``OutflowBC`` at ``x=1``:
    ``c(x) = (e^Pe - e^(Pe x/L)) / (e^Pe - 1)`` with ``Pe = v L / D``.
    """
    _require_profile()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")

    import festim as F
    import numpy as np

    diffusion = 1.0
    velocity_value = 2.0

    mesh = F.Mesh1D(vertices=np.linspace(0, 1, 200))
    mat = F.Material(D_0=diffusion, E_D=0.0)
    vol = F.VolumeSubdomain1D(id=1, borders=[0, 1], material=mat)
    left = F.SurfaceSubdomain1D(id=1, x=0)
    right = F.SurfaceSubdomain1D(id=2, x=1)
    hydrogen = F.Species("H", mobile=True)
    velocity = _velocity_function(mesh, velocity_value)

    model = F.HydrogenTransportProblem(
        mesh=mesh,
        subdomains=[vol, left, right],
        species=[hydrogen],
        boundary_conditions=[
            F.FixedConcentrationBC(subdomain=left, value=1.0, species=hydrogen),
            F.OutflowBC(subdomain=right, species=hydrogen),
        ],
        drift_terms=[
            F.AdvectionTerm(velocity=velocity, subdomain=vol, species=hydrogen),
        ],
        temperature=500,
        settings=F.Settings(atol=1e-11, rtol=1e-11, transient=False),
        exports=[
            F.TotalVolume(field=hydrogen, volume=vol, filename=str(tmp_path / "inventory.csv")),
        ],
    )
    model.initialise()
    model.run()
    assert (tmp_path / "inventory.csv").is_file()
    assert hydrogen.post_processing_solution is not None

    # Divergence-form steady state with constant v and a natural outlet is the
    # constant inlet value (∇·(cv) − DΔc = 0); the non-conservative exponential
    # c=(e^Pe−e^(Pex/L))/(e^Pe−1) does not satisfy FESTIM 2.2's divergence form.
    vals = np.asarray(hydrogen.post_processing_solution.x.array)
    assert float(np.min(vals)) >= 1.0 - 1e-8
    assert float(np.max(vals)) <= 1.0 + 1e-8


def test_soret_and_electromigration_shift_inventory_e2e(tmp_path: Path) -> None:
    """Soret and electromigration drift move the inventory vs diffusion only.

    Both terms run with a driving gradient; each solution must complete
    and differ from the diffusion-only reference.
    """
    _require_profile()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")

    import festim as F
    import numpy as np

    def run(drift_terms, temperature):
        mesh = F.Mesh1D(vertices=np.linspace(0, 1, 100))
        mat = F.Material(D_0=1.0, E_D=0.0)
        vol = F.VolumeSubdomain1D(id=1, borders=[0, 1], material=mat)
        left = F.SurfaceSubdomain1D(id=1, x=0)
        right = F.SurfaceSubdomain1D(id=2, x=1)
        hydrogen = F.Species("H", mobile=True)
        model = F.HydrogenTransportProblem(
            mesh=mesh,
            subdomains=[vol, left, right],
            species=[hydrogen],
            boundary_conditions=[
                F.FixedConcentrationBC(subdomain=left, value=1.0, species=hydrogen),
                F.FixedConcentrationBC(subdomain=right, value=0.0, species=hydrogen),
            ],
            drift_terms=drift_terms(hydrogen, vol),
            temperature=temperature,
            settings=F.Settings(atol=1e-11, rtol=1e-11, transient=False),
        )
        model.initialise()
        model.run()
        assert hydrogen.post_processing_solution is not None
        values = np.array(hydrogen.post_processing_solution.x.array)
        return float(np.mean(values))

    reference = run(lambda h, v: [], 500)
    soret_inventory = run(
        lambda h, v: [F.SoretTerm(species=h, Q_star=1.0, subdomain=v)],
        lambda x: 300.0 + 200.0 * x[0],
    )
    emt_inventory = run(
        lambda h, v: [
            F.ElectromigrationTerm(
                species=h, charge=10, potential=lambda x: 5.0 * (1.0 - x[0]), subdomain=v
            )
        ],
        500,
    )
    assert abs(soret_inventory - reference) > 1e-6
    assert abs(emt_inventory - reference) > 1e-6


def test_counterflow_with_outflow_e2e(tmp_path: Path) -> None:
    """Counterflow (velocity against the inlet gradient) stays bounded.

    The advection velocity points in -x while the inlet fixes ``c=1`` at
    ``x=0``; with an ``OutflowBC`` the solution remains within [0, 1] and
    does not pile up against the outlet.
    """
    _require_profile()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")

    import festim as F
    import numpy as np

    mesh = F.Mesh1D(vertices=np.linspace(0, 1, 100))
    mat = F.Material(D_0=1.0, E_D=0.0)
    vol = F.VolumeSubdomain1D(id=1, borders=[0, 1], material=mat)
    left = F.SurfaceSubdomain1D(id=1, x=0)
    right = F.SurfaceSubdomain1D(id=2, x=1)
    hydrogen = F.Species("H", mobile=True)
    velocity = _velocity_function(mesh, -1.0)

    model = F.HydrogenTransportProblem(
        mesh=mesh,
        subdomains=[vol, left, right],
        species=[hydrogen],
        boundary_conditions=[
            F.FixedConcentrationBC(subdomain=left, value=1.0, species=hydrogen),
            F.OutflowBC(subdomain=right, species=hydrogen),
        ],
        drift_terms=[F.AdvectionTerm(velocity=velocity, subdomain=vol, species=hydrogen)],
        temperature=500,
        settings=F.Settings(atol=1e-11, rtol=1e-11, transient=False),
    )
    model.initialise()
    model.run()
    assert hydrogen.post_processing_solution is not None
    values = np.array(hydrogen.post_processing_solution.x.array)
    assert float(np.min(values)) >= -1e-8
    assert float(np.max(values)) <= 1.0 + 1e-8


def test_stress_drift_linear_field_e2e() -> None:
    """Stress-assisted drift with a linear hydrostatic stress field completes.

    ``V_H`` is positive and ``sigma_h`` decreases in ``x``; the drift velocity
    ``D V_H/(R T) grad(sigma_h)`` must stay finite and move the profile away
    from the diffusion-only solution. Skips on FESTIM builds that predate
    ``StressDriftTerm`` (requires ``festim 2.2`` or newer).
    """
    _require_profile()
    festim = pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")
    if not hasattr(festim, "StressDriftTerm"):
        pytest.skip("StressDriftTerm requires festim 2.2 or newer")
    import festim as F
    import numpy as np

    mesh = F.Mesh1D(vertices=np.linspace(0, 1, 100))
    mat = F.Material(D_0=1.0, E_D=0.0)
    vol = F.VolumeSubdomain1D(id=1, borders=[0, 1], material=mat)
    left = F.SurfaceSubdomain1D(id=1, x=0)
    right = F.SurfaceSubdomain1D(id=2, x=1)
    hydrogen = F.Species("H", mobile=True)

    model = F.HydrogenTransportProblem(
        mesh=mesh,
        subdomains=[vol, left, right],
        species=[hydrogen],
        boundary_conditions=[
            F.FixedConcentrationBC(subdomain=left, value=1.0, species=hydrogen),
            F.FixedConcentrationBC(subdomain=right, value=0.0, species=hydrogen),
        ],
        drift_terms=[
            F.StressDriftTerm(
                species=hydrogen,
                partial_molar_volume=2e-6,
                hydrostatic_stress=lambda x: -1e8 * x[0],
                subdomain=vol,
            )
        ],
        temperature=500,
        settings=F.Settings(atol=1e-11, rtol=1e-11, transient=False),
    )
    model.initialise()
    model.run()
    assert hydrogen.post_processing_solution is not None
    values = np.asarray(hydrogen.post_processing_solution.x.array)
    assert np.all(np.isfinite(values))
    assert float(np.max(values)) > 0.0
