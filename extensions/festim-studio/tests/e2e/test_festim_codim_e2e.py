#!/usr/bin/env python3
"""End-to-end: codimensional manifolds (coupling, boundary, exports).

Shapes mirror system tests for codim-1 manifolds: an interior manifold at
x = 0.5 between two bulk halves with closed-form steady values J = 4/3,
c_L = 14/9, c_G = 8/9, c_R = 4/9; exports of the manifold volume and of the
bulk flux on the manifold facets; and the serial versus mpirun interior-
manifold refusal.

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


def _build_interior_manifold(n: int = 20, exports=()):
    """Left bulk, right bulk and an interior manifold between them."""
    import dolfinx
    import festim as F
    import numpy as np
    from mpi4py import MPI

    bulk_diffusion, manifold_diffusion = 1.5, 0.7
    k_left, k_right = 2.0, 3.0
    left_id, right_id, gamma_id, outer_l_id, outer_r_id = 1, 2, 3, 4, 5
    plane = 0.5
    mesh = dolfinx.mesh.create_unit_square(MPI.COMM_WORLD, n, n)
    left = F.VolumeSubdomain(
        id=left_id,
        material=F.Material(D_0=bulk_diffusion, E_D=0.0),
        locator=lambda x: x[0] <= plane + 1e-14,
    )
    right = F.VolumeSubdomain(
        id=right_id,
        material=F.Material(D_0=bulk_diffusion, E_D=0.0),
        locator=lambda x: x[0] >= plane - 1e-14,
    )
    gamma = F.VolumeSubdomain(
        id=gamma_id,
        material=F.Material(D_0=manifold_diffusion, E_D=0.0),
        dim=1,
        locator=lambda x: np.isclose(x[0], plane),
    )
    outer_l = F.SurfaceSubdomain(id=outer_l_id, locator=lambda x: np.isclose(x[0], 0.0))
    outer_r = F.SurfaceSubdomain(id=outer_r_id, locator=lambda x: np.isclose(x[0], 1.0))
    spec_l = F.Species("H_l", subdomains=[left])
    spec_r = F.Species("H_r", subdomains=[right])
    spec_g = F.Species("H_g", subdomains=[gamma])
    sources = [
        F.ParticleSource(
            value=lambda c_g, c_b: k_left * (c_b - c_g),
            species=spec_g,
            volume=gamma,
            species_dependent_value={"c_b": spec_l, "c_g": spec_g},
        ),
        F.ParticleSource(
            value=lambda c_g, c_b: k_right * (c_b - c_g),
            species=spec_g,
            volume=gamma,
            species_dependent_value={"c_b": spec_r, "c_g": spec_g},
        ),
    ]
    bcs = [
        F.ParticleFluxBC(
            subdomain=gamma,
            species=spec_l,
            value=lambda c_g, c_b: k_left * (c_g - c_b),
            species_dependent_value={"c_b": spec_l, "c_g": spec_g},
        ),
        F.ParticleFluxBC(
            subdomain=gamma,
            species=spec_r,
            value=lambda c_g, c_b: k_right * (c_g - c_b),
            species_dependent_value={"c_b": spec_r, "c_g": spec_g},
        ),
        F.FixedConcentrationBC(subdomain=outer_l, value=2.0, species=spec_l),
        F.FixedConcentrationBC(subdomain=outer_r, value=0.0, species=spec_r),
    ]
    model = F.HydrogenTransportProblemDiscontinuous(
        mesh=F.Mesh(mesh),
        species=[spec_l, spec_r, spec_g],
        subdomains=[left, right, gamma, outer_l, outer_r],
        sources=sources,
        boundary_conditions=bcs,
        exports=list(exports),
        temperature=500,
        settings=F.Settings(atol=1e-12, rtol=1e-12, transient=False),
    )
    return model, (left, right, gamma), (spec_l, spec_r, spec_g)


def test_interior_manifold_coupling_e2e() -> None:
    """The interior manifold matches the closed-form steady solution."""
    _require_profile()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")
    import numpy as np

    model, (left, right, gamma), (spec_l, spec_r, spec_g) = _build_interior_manifold()
    model.initialise()
    model.run()
    c_l = spec_l.subdomain_to_post_processing_solution[left].x.array
    c_r = spec_r.subdomain_to_post_processing_solution[right].x.array
    c_g = spec_g.subdomain_to_post_processing_solution[gamma].x.array
    assert np.isclose(c_l.min(), 14 / 9, atol=1e-8)
    assert np.isclose(c_r.max(), 4 / 9, atol=1e-8)
    assert np.allclose(c_g, 8 / 9, atol=1e-8)


def test_manifold_exports_e2e() -> None:
    """Manifold volume and bulk flux on manifold facets match closed forms."""
    _require_profile()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")
    import festim as F
    import numpy as np

    model, (left, right, gamma), (spec_l, spec_r, spec_g) = _build_interior_manifold(n=20)
    model.exports = [
        F.SurfaceFlux(field=spec_l, surface=gamma),
        F.SurfaceFlux(field=spec_r, surface=gamma),
        F.TotalVolume(field=spec_g, volume=gamma),
    ]
    model.initialise()
    model.run()
    flux_left, flux_right, total_manifold = (export.data[-1] for export in model.exports)
    # J = 4/3 crosses the manifold; Gamma has unit measure.
    assert np.isclose(flux_left, 4 / 3, atol=1e-8)
    assert np.isclose(flux_right, -4 / 3, atol=1e-8)
    assert np.isclose(total_manifold, 8 / 9, atol=1e-8)
    assert np.isclose(flux_left + flux_right, 0.0, atol=1e-10)


def test_manifold_boundary_dirichlet_matches_analytic_e2e() -> None:
    """Dirichlet at both ends of a standalone manifold converges in order."""
    _require_profile()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")
    import dolfinx
    import festim as F
    import numpy as np
    from mpi4py import MPI

    def max_error(n: int) -> float:
        length, height = 1.0, 1.0
        mesh = dolfinx.mesh.create_rectangle(
            MPI.COMM_WORLD,
            [np.array([0.0, 0.0]), np.array([length, height])],
            [n, max(2, n // 4)],
        )
        wall = F.VolumeSubdomain(
            id=1,
            material=F.Material(D_0=1.0, E_D=0.0),
            locator=lambda x: np.full_like(x[0], True, dtype=bool),
        )
        gamma = F.VolumeSubdomain(
            id=2,
            material=F.Material(D_0=1.0, E_D=0.0),
            dim=1,
            locator=lambda x: np.isclose(x[1], height),
        )
        inlet = F.SurfaceSubdomain(id=3, dim=0, locator=lambda x: np.isclose(x[0], 0))
        outlet = F.SurfaceSubdomain(id=4, dim=0, locator=lambda x: np.isclose(x[0], length))
        outer = F.SurfaceSubdomain(id=5, locator=lambda x: np.isclose(x[1], 0.0))
        spec_wall = F.Species("c_wall", subdomains=[wall])
        spec_gamma = F.Species("c_gamma", subdomains=[gamma])
        model = F.HydrogenTransportProblemDiscontinuous(
            mesh=F.Mesh(mesh),
            species=[spec_wall, spec_gamma],
            subdomains=[wall, gamma, inlet, outlet, outer],
            boundary_conditions=[
                F.FixedConcentrationBC(subdomain=inlet, value=1.0, species=spec_gamma),
                F.FixedConcentrationBC(subdomain=outlet, value=0.0, species=spec_gamma),
                F.FixedConcentrationBC(subdomain=outer, value=0.0, species=spec_wall),
            ],
            temperature=500,
            settings=F.Settings(atol=1e-12, rtol=1e-12, transient=False),
        )
        model.show_progress_bar = False
        model.initialise()
        model.run()
        concentration = spec_gamma.subdomain_to_post_processing_solution[gamma]
        x = concentration.function_space.tabulate_dof_coordinates()[:, 0]
        exact = 1.0 - x / length
        return float(np.max(np.abs(concentration.x.array - exact)))

    refinements = [10, 20, 40]
    errors = [max_error(n) for n in refinements]
    # The exact profile (1 - x/L) is linear, so P1 dofs match it to machine
    # precision (errors ~1e-16). Order-rate is meaningless at roundoff, so the
    # assertion is absolute: every entry must match the linear profile.
    assert all(error < 1e-12 for error in errors), errors


def test_interior_manifold_parallel_refusal_e2e(tmp_path) -> None:
    """Serial interior manifolds run; mpirun refuses with a clear error."""
    _require_profile()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")
    import numpy as np

    model, _subdomains, _species = _build_interior_manifold(n=8)
    model.initialise()
    model.run()
    assert np.allclose(
        _species[2].subdomain_to_post_processing_solution[_subdomains[2]].x.array,
        8 / 9,
        atol=1e-6,
    )
    # mpirun comparison: write a tiny script that initialises the same model.
    import shutil
    import subprocess

    if os.environ.get("NUKE_TEST_PYTHON"):
        import sys

        python = os.path.join(os.path.dirname(os.environ["NUKE_TEST_PYTHON"]), "python")
        if not os.path.isfile(python):
            python = sys.executable
    else:
        python = sys.executable
    script = tmp_path / "interior_manifold.py"
    script.write_text(
        "import dolfinx\nimport numpy as np\nfrom mpi4py import MPI\n"
        "import festim as F\n"
        "mesh = dolfinx.mesh.create_unit_square(MPI.COMM_WORLD, 8, 8)\n"
        "bulk = F.VolumeSubdomain(id=1, material=F.Material(D_0=1.5, E_D=0.0), "
        "locator=lambda x: np.full_like(x[0], True, dtype=bool))\n"
        "gamma = F.VolumeSubdomain(id=3, material=F.Material(D_0=0.7, E_D=0.0), "
        "dim=1, locator=lambda x: np.isclose(x[0], 0.5))\n"
        "H_b = F.Species('H_b', subdomains=[bulk])\n"
        "H_g = F.Species('H_g', subdomains=[gamma])\n"
        "model = F.HydrogenTransportProblemDiscontinuous(mesh=F.Mesh(mesh), "
        "species=[H_b, H_g], subdomains=[bulk, gamma], temperature=500, "
        "settings=F.Settings(atol=1e-12, rtol=1e-12, transient=False))\n"
        "model.initialise()\n",
        encoding="utf-8",
    )
    mpirun = shutil.which("mpirun")

    # Probe PMI-fabric health: a launcher that exists but cannot init MPI
    # (e.g. PMIx claims unsupported) counts as unavailable. Bare mpi4py
    # imports can succeed while ``import festim`` aborts under mpirun, so
    # probe with ``festim``.
    def _mpi_healthy() -> bool:
        if mpirun is None:
            return False
        try:
            probe = subprocess.run(
                [mpirun, "-np", "2", python, "-c", "import festim"],
                capture_output=True,
                text=True,
                timeout=60,
            )
        except subprocess.TimeoutExpired:
            return False
        return probe.returncode == 0

    # The validator-level refusal is the deterministic gate; the mpirun run
    # is compared against it when the launcher is available.
    import festim_service

    state = {
        "mesh": [
            {
                "id": 1,
                "kind": "mesh1d",
                "coordinateSystem": "cartesian",
                "vertices": [0, 0.5, 1],
                "meshDimension": 1,
            }
        ],
        "subdomains": [
            {"id": 1, "kind": "volume", "borders": [0, 1], "material": "W"},
            {"id": 2, "kind": "volume", "dim": 0, "material": "W", "placement": "interior"},
            {"id": 3, "kind": "surface", "x": 0},
        ],
        "materials": [{"id": 1, "name": "W", "d0": 1e-6, "eD": 0.5}],
        "species": [{"id": 1, "name": "H", "mobile": True, "subdomains": [1]}],
        "boundaryConditions": [
            {
                "id": 1,
                "kind": "fixed-concentration",
                "subdomainId": 3,
                "value": 1e20,
                "speciesId": 1,
            }
        ],
        "temperature": [{"id": 1, "kind": "constant", "value": 500}],
        "settings": {
            "atol": 1e10,
            "rtol": 1e-10,
            "maxIterations": 30,
            "transient": False,
            "elementDegree": 1,
            "stepsize": {"initialValue": 1.0},
        },
        "exports": [],
        "problemKind": "discontinuous",
    }
    refused = festim_service.run_case({"state": state, "mpi": {"processes": 2}})
    assert refused["success"] is False
    assert "parallel" in str(refused["error"]).lower()
    if mpirun is None or not _mpi_healthy():
        pytest.skip("mpirun not found; serial run and validator refusal already verified")
    result = subprocess.run(
        [mpirun, "-np", "2", python, str(script)],
        capture_output=True,
        text=True,
        timeout=300,
    )
    assert result.returncode != 0
    combined = (result.stderr or "") + (result.stdout or "")
    assert "parallel" in combined.lower() or "interior" in combined.lower()
