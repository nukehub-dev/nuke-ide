#!/usr/bin/env python3
"""End-to-end: MMS heat and coupled heat-hydrogen runs.

Shapes mirror the upstream verification cases: steady MMS heat transfer
and the transient coupled heat + hydrogen MMS with L2 errors below 2e-7.
The generated heat and coupled scripts are also checked for the expected
problem classes and the non-matching-mesh transfer note.

Gates:
    NUKE_TEST_PYTHON    Full-dependency Python environment.
    NUKE_E2E_FESTIM     Set to ``1`` to enable FESTIM end-to-end runs.

Skips cleanly in the minimal profile (pytest + numpy only).
"""

from __future__ import annotations

import os
import sys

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


def test_generate_heat_and_coupled_branches():
    """Generation emits heat and coupled scripts with the expected classes."""
    _require_profile()
    festim = pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    del festim
    import festim_service

    state = {
        "mesh": [
            {"id": 1, "kind": "mesh1d", "coordinateSystem": "cartesian", "vertices": [0, 0.5, 1]}
        ],
        "subdomains": [
            {"id": 1, "kind": "volume", "borders": [0, 1], "material": "W"},
            {"id": 2, "kind": "surface", "x": 0},
            {"id": 3, "kind": "surface", "x": 1},
        ],
        "materials": [
            {
                "id": 1,
                "name": "W",
                "d0": 1.0,
                "eD": 0.0,
                "thermalConductivity": 1.0,
                "density": 1.0,
                "heatCapacity": 1.0,
            }
        ],
        "species": [{"id": 1, "name": "H", "mobile": True}],
        "sources": [{"id": 1, "kind": "heat", "volumeId": 1, "value": 1.0}],
        "boundaryConditions": [
            {"id": 1, "kind": "fixed-temperature", "subdomainId": 2, "value": 500}
        ],
        "temperature": [{"id": 1, "kind": "constant", "value": 500}],
        "settings": {
            "atol": 1e-10,
            "rtol": 1e-10,
            "maxIterations": 30,
            "transient": True,
            "finalTime": 1.0,
            "elementDegree": 1,
            "stepsize": {"initialValue": 0.1},
        },
        "exports": [],
        "heatProblem": [{"id": 1, "name": "heat"}],
        "coupledProblem": [{"id": 1, "name": "coupled", "nonMatchingMeshes": True}],
    }
    generated = festim_service.generate_model_py({"state": state})
    assert generated["success"] is True
    assert "HeatTransferProblem" in str(generated.get("heatModelPy", ""))
    assert "CoupledTransientHeatTransferHydrogenTransport" in str(
        generated.get("coupledModelPy", "")
    )
    assert "nmm_interpolate" in str(generated.get("coupledModelPy", ""))


def test_mms_heat_steady_e2e() -> None:
    """Steady MMS heat transfer matches the sine profile.

    Mirrors the steady heat verification with a 1 + sin(2*pi*x) profile and
    a manufactured source -div(k grad T).
    """
    _require_profile()
    festim = pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")
    import numpy as np
    import ufl

    test_mesh = festim.Mesh1D(vertices=np.linspace(0, 1, 10000))
    x_1d = ufl.SpatialCoordinate(test_mesh.mesh)
    thermal_conductivity = 1.5

    def exact_ufl(x):
        return 1 + ufl.sin(2 * ufl.pi * x[0])

    def exact_np(x):
        return 1 + np.sin(2 * np.pi * x[0])

    mat = festim.Material(name="mat", D_0=1, E_D=1, thermal_conductivity=thermal_conductivity)
    vol = festim.VolumeSubdomain1D(id=1, borders=[0, 1], material=mat)
    left = festim.SurfaceSubdomain1D(id=1, x=0)
    right = festim.SurfaceSubdomain1D(id=2, x=1)

    model = festim.HeatTransferProblem(
        mesh=test_mesh,
        subdomains=[vol, left, right],
        boundary_conditions=[
            festim.FixedTemperatureBC(subdomain=left, value=exact_ufl),
            festim.FixedTemperatureBC(subdomain=right, value=exact_ufl),
        ],
        sources=[
            festim.HeatSource(
                value=-ufl.div(thermal_conductivity * ufl.grad(exact_ufl(x_1d))),
                volume=vol,
            )
        ],
        settings=festim.Settings(atol=1e-10, rtol=1e-10, transient=False),
    )
    model.initialise()
    model.run()
    l2_error = _error_l2(model.u, exact_np)
    assert l2_error < 2e-7


def test_coupled_heat_hydrogen_mms_e2e() -> None:
    """Transient coupled heat + hydrogen MMS on a matching mesh.

    Temperature follows 3*x^2 + 10*t with a manufactured heat source; the
    mobile hydrogen solution follows 2*x^2 + 15*t. L2 errors stay below 2e-7.
    """
    _require_profile()
    festim = pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")
    import numpy as np
    import ufl

    density, heat_capacity = 1.2, 2.6
    thermal_conductivity = 4.2
    d_0, e_d = 1.2, 0.1
    k_b = festim.k_B
    final_time = 1

    test_mesh = festim.Mesh1D(vertices=np.linspace(0, 1, 2000))
    test_mat = festim.Material(
        D_0=d_0,
        E_D=e_d,
        thermal_conductivity=thermal_conductivity,
        density=density,
        heat_capacity=heat_capacity,
    )
    test_vol = festim.VolumeSubdomain1D(id=1, borders=[0, 1], material=test_mat)
    left_sub = festim.SurfaceSubdomain1D(id=2, x=0)
    right_sub = festim.SurfaceSubdomain1D(id=3, x=1)
    test_mobile = festim.Species("mobile", mobile=True)

    def exact_t(x, t):
        return 3 * x[0] ** 2 + 10 * t

    mms_t_source = density * heat_capacity * 10 - thermal_conductivity * 6

    heat_problem = festim.HeatTransferProblem(
        mesh=test_mesh,
        subdomains=[test_vol, left_sub, right_sub],
        boundary_conditions=[
            festim.FixedTemperatureBC(subdomain=left_sub, value=exact_t),
            festim.FixedTemperatureBC(subdomain=right_sub, value=exact_t),
        ],
        sources=[festim.HeatSource(value=mms_t_source, volume=test_vol)],
        initial_condition=festim.InitialTemperature(value=lambda x: exact_t(x, 0), volume=test_vol),
        settings=festim.Settings(
            atol=1e-10,
            rtol=1e-10,
            transient=True,
            stepsize=final_time / 20,
            final_time=final_time,
        ),
    )

    def exact_mobile(x, t):
        return 2 * x[0] ** 2 + 15 * t

    def d_field(x, t):
        return d_0 * ufl.exp(-e_d / (k_b * exact_t(x, t)))

    def mms_mobile_source(x, t):
        return 15 - ufl.div(d_field(x, t) * ufl.grad(exact_mobile(x, t)))

    hydrogen_problem = festim.HydrogenTransportProblem(
        mesh=test_mesh,
        subdomains=[test_vol, left_sub, right_sub],
        boundary_conditions=[
            festim.FixedConcentrationBC(
                subdomain=left_sub, value=exact_mobile, species=test_mobile
            ),
            festim.FixedConcentrationBC(
                subdomain=right_sub, value=exact_mobile, species=test_mobile
            ),
        ],
        species=[test_mobile],
        initial_conditions=[
            festim.InitialConcentration(
                value=lambda x: exact_mobile(x, t=0), species=test_mobile, volume=test_vol
            )
        ],
        sources=[
            festim.ParticleSource(value=mms_mobile_source, volume=test_vol, species=test_mobile)
        ],
        settings=festim.Settings(
            atol=1e-10,
            rtol=1e-10,
            transient=True,
            stepsize=final_time / 20,
            final_time=final_time,
        ),
    )

    coupled = festim.CoupledTransientHeatTransferHydrogenTransport(
        heat_problem=heat_problem,
        hydrogen_problem=hydrogen_problem,
    )
    coupled.initialise()
    coupled.run()

    def exact_final_mobile(x):
        return exact_mobile(x, t=final_time)

    l2_mobile = _error_l2(test_mobile.post_processing_solution, exact_final_mobile)
    assert l2_mobile < 2e-7


def test_coupled_non_matching_mesh_e2e() -> None:
    """Coupled run on non-matching meshes interpolates temperature.

    Coarse heat mesh (500 cells) transfers to a fine hydrogen mesh (2000
    cells) via nmm_interpolate; the mobile L2 error stays below 2e-7.
    """
    _require_profile()
    festim = pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")
    import numpy as np
    import ufl

    density, heat_capacity = 1.3, 2.3
    thermal_conductivity = 4.1
    d_0, e_d = 1.3, 0.2
    k_b = festim.k_B
    final_time = 5

    test_mat = festim.Material(
        D_0=d_0,
        E_D=e_d,
        thermal_conductivity=thermal_conductivity,
        density=density,
        heat_capacity=heat_capacity,
    )
    test_vol = festim.VolumeSubdomain1D(id=1, borders=[0, 1], material=test_mat)
    left_sub = festim.SurfaceSubdomain1D(id=2, x=0)
    right_sub = festim.SurfaceSubdomain1D(id=3, x=1)
    test_mobile = festim.Species("mobile", mobile=True)

    def exact_t(x, t):
        return 2 * x[0] ** 2 + 5 * t

    mms_t_source = density * heat_capacity * 5 - thermal_conductivity * 4
    coarse_mesh = festim.Mesh1D(vertices=np.linspace(0, 1, 500))

    heat_problem = festim.HeatTransferProblem(
        mesh=coarse_mesh,
        subdomains=[test_vol, left_sub, right_sub],
        boundary_conditions=[
            festim.FixedTemperatureBC(subdomain=left_sub, value=exact_t),
            festim.FixedTemperatureBC(subdomain=right_sub, value=exact_t),
        ],
        sources=[festim.HeatSource(value=mms_t_source, volume=test_vol)],
        initial_condition=festim.InitialTemperature(value=lambda x: exact_t(x, 0), volume=test_vol),
        settings=festim.Settings(
            atol=1e-10,
            rtol=1e-10,
            transient=True,
            final_time=final_time,
            stepsize=final_time / 20,
        ),
    )

    def exact_mobile(x, t):
        return 4 * x[0] ** 2 + 10 * t

    def d_field(x, t):
        return d_0 * ufl.exp(-e_d / (k_b * exact_t(x, t)))

    def mms_mobile_source(x, t):
        return 10 - ufl.div(d_field(x, t) * ufl.grad(exact_mobile(x, t)))

    fine_mesh = festim.Mesh1D(vertices=np.linspace(0, 1, 2000))

    hydrogen_problem = festim.HydrogenTransportProblem(
        mesh=fine_mesh,
        subdomains=[test_vol, left_sub, right_sub],
        boundary_conditions=[
            festim.FixedConcentrationBC(
                subdomain=left_sub, value=exact_mobile, species=test_mobile
            ),
            festim.FixedConcentrationBC(
                subdomain=right_sub, value=exact_mobile, species=test_mobile
            ),
        ],
        species=[test_mobile],
        initial_conditions=[
            festim.InitialConcentration(
                value=lambda x: exact_mobile(x, t=0), species=test_mobile, volume=test_vol
            )
        ],
        sources=[
            festim.ParticleSource(value=mms_mobile_source, volume=test_vol, species=test_mobile)
        ],
        settings=festim.Settings(
            atol=1e-10,
            rtol=1e-10,
            transient=True,
            final_time=final_time,
            stepsize=final_time / 20,
        ),
    )

    coupled = festim.CoupledTransientHeatTransferHydrogenTransport(
        heat_problem=heat_problem,
        hydrogen_problem=hydrogen_problem,
    )
    assert coupled.non_matching_meshes is True
    coupled.initialise()
    coupled.run()

    def exact_solution(x):
        return exact_mobile(x, t=final_time)

    l2_error = _error_l2(test_mobile.post_processing_solution, exact_solution)
    assert l2_error < 2e-7
