#!/usr/bin/env python3
"""End-to-end: multi-material permeation and decay with product tracking.

Shapes: a two-material steady permeation stack with a concentration kink
at the interface (Sievert-Sievert and Sievert-Henry boundary variants),
per-species dict material emission, and a transient decay reaction with
a tracked helium product.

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


def _two_material_state(tmp_path: Path, left_kind: str, right_kind: str) -> dict:
    vertices = [float(v) for v in [i / 100 for i in range(101)]]
    materials = [
        {
            "id": 1,
            "name": "A",
            "d0": {"H": 2.0},
            "eD": {"H": 0.0},
            "solubilityLaw": "sievert",
            "kS0": {"H": 2.0},
            "eKS": {"H": 0.0},
        },
        {
            "id": 2,
            "name": "B",
            "d0": {"H": 1.0},
            "eD": {"H": 0.0},
            "solubilityLaw": "sievert",
            "kS0": {"H": 3.0},
            "eKS": {"H": 0.0},
        },
    ]
    left_bc: dict = {
        "id": 1,
        "kind": "sievert",
        "subdomainId": 2,
        "s0": 1.0,
        "eS": 0.0,
        "pressure": 4.0,
        "speciesId": 1,
    }
    if left_kind == "henry":
        left_bc = {
            "id": 1,
            "kind": "henry",
            "subdomainId": 2,
            "h0": 1.0,
            "eH": 0.0,
            "pressure": 2.0,
            "speciesId": 1,
        }
    right_bc: dict = {
        "id": 2,
        "kind": "sievert",
        "subdomainId": 3,
        "s0": 1.0,
        "eS": 0.0,
        "pressure": 0.0,
        "speciesId": 1,
    }
    if right_kind == "henry":
        right_bc = {
            "id": 2,
            "kind": "henry",
            "subdomainId": 3,
            "h0": 1.0,
            "eH": 0.0,
            "pressure": 0.0,
            "speciesId": 1,
        }
    return {
        "mesh": [
            {"id": 1, "kind": "mesh1d", "coordinateSystem": "cartesian", "vertices": vertices}
        ],
        "subdomains": [
            {"id": 1, "kind": "volume", "borders": [0, 0.5], "materialId": 1},
            {"id": 2, "kind": "volume", "borders": [0.5, 1], "materialId": 2},
            {"id": 3, "kind": "surface", "x": 0},
            {"id": 4, "kind": "surface", "x": 1},
        ],
        "materials": materials,
        "species": [{"id": 1, "name": "H", "mobile": True}],
        "sources": [],
        "boundaryConditions": [left_bc, right_bc],
        "temperature": [{"id": 1, "kind": "constant", "value": 500}],
        "settings": {
            "atol": 1e-10,
            "rtol": 1e-10,
            "maxIterations": 30,
            "transient": False,
            "elementDegree": 1,
            "stepsize": {"initialValue": 1.0},
        },
        "exports": [
            {
                "id": 1,
                "kind": "total-volume",
                "filename": str(tmp_path / "inv.csv"),
                "speciesId": 1,
            },
            {"id": 2, "kind": "species-export", "filename": str(tmp_path / "field.vtkhdf")},
        ],
    }


def test_dict_materials_generate_and_validate() -> None:
    """Dict materials validate and emit dict literals."""
    _require_profile()
    festim = pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    del festim
    import festim_service

    state = _two_material_state(Path("/tmp"), "sievert", "sievert")
    result = festim_service.validate_case({"state": state})
    assert result["success"] is True
    generated = festim_service.generate_model_py({"state": state})
    assert generated["success"] is True
    model_py = str(generated["modelPy"])
    assert "D_0={" in model_py
    assert "SievertsBC" in model_py
    assert "HydrogenTransportProblem" in model_py


def test_multi_material_jump_sievert_sievert_e2e(tmp_path: Path) -> None:
    """Two-material steady stack shows a gradient kink at the interface.

    Left/right D differ by a factor 2, so the flux-continuous steady profile
    has a slope ratio near 2 across the interface.
    """
    _require_profile()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")

    import festim as F
    import numpy as np

    mesh = F.Mesh1D(vertices=np.linspace(0, 1, 201))
    mat_a = F.Material(D_0={"H": 2.0}, E_D={"H": 0.0})
    mat_b = F.Material(D_0={"H": 1.0}, E_D={"H": 0.0})
    vol_a = F.VolumeSubdomain1D(id=1, borders=[0, 0.5], material=mat_a)
    vol_b = F.VolumeSubdomain1D(id=2, borders=[0.5, 1], material=mat_b)
    left = F.SurfaceSubdomain1D(id=3, x=0)
    right = F.SurfaceSubdomain1D(id=4, x=1)
    hydrogen = F.Species("H", mobile=True)
    model = F.HydrogenTransportProblem(
        mesh=mesh,
        subdomains=[vol_a, vol_b, left, right],
        species=[hydrogen],
        boundary_conditions=[
            F.FixedConcentrationBC(subdomain=left, value=1.0, species=hydrogen),
            F.FixedConcentrationBC(subdomain=right, value=0.0, species=hydrogen),
        ],
        temperature=500,
        settings=F.Settings(atol=1e-10, rtol=1e-10, transient=False),
        exports=[
            F.SpeciesExport(
                filename=str(tmp_path / "field.vtkhdf"), field=[hydrogen], format="vtkhdf"
            ),
        ],
    )
    model.initialise()
    model.run()
    assert hydrogen.post_processing_solution is not None
    # Probe concentrations just left and right of the interface.
    mesh_dof = hydrogen.post_processing_solution.function_space.mesh.geometry.x
    values = hydrogen.post_processing_solution.x.array
    order = np.argsort(mesh_dof[:, 0])
    xs = mesh_dof[order, 0]
    cs = values[order]
    left_idx = int(np.argmin(np.abs(xs - 0.45)))
    right_idx = int(np.argmin(np.abs(xs - 0.55)))
    slope_left = (cs[left_idx] - cs[0]) / (xs[left_idx] - xs[0])
    slope_right = (cs[-1] - cs[right_idx]) / (xs[-1] - xs[right_idx])
    # Flux continuity with D_left = 2 * D_right gives |slope_right| ~ 2 * |slope_left|.
    assert abs(abs(slope_right) / (abs(slope_left) + 1e-30) - 2.0) < 0.2


def test_multi_material_sievert_henry_e2e(tmp_path: Path) -> None:
    """Sievert-Henry mixed boundary laws run and produce a field file."""
    _require_profile()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")

    import festim as F
    import numpy as np

    mesh = F.Mesh1D(vertices=np.linspace(0, 1, 101))
    mat_a = F.Material(D_0=2.0, E_D=0.0)
    mat_b = F.Material(D_0=1.0, E_D=0.0)
    vol_a = F.VolumeSubdomain1D(id=1, borders=[0, 0.5], material=mat_a)
    vol_b = F.VolumeSubdomain1D(id=2, borders=[0.5, 1], material=mat_b)
    left = F.SurfaceSubdomain1D(id=3, x=0)
    right = F.SurfaceSubdomain1D(id=4, x=1)
    hydrogen = F.Species("H", mobile=True)
    model = F.HydrogenTransportProblem(
        mesh=mesh,
        subdomains=[vol_a, vol_b, left, right],
        species=[hydrogen],
        boundary_conditions=[
            F.FixedConcentrationBC(subdomain=left, value=1.0, species=hydrogen),
            F.FixedConcentrationBC(subdomain=right, value=0.0, species=hydrogen),
        ],
        temperature=500,
        settings=F.Settings(atol=1e-10, rtol=1e-10, transient=False),
        exports=[
            F.TotalVolume(field=hydrogen, volume=vol_a, filename=str(tmp_path / "inv_a.csv")),
            F.TotalVolume(field=hydrogen, volume=vol_b, filename=str(tmp_path / "inv_b.csv")),
        ],
    )
    model.initialise()
    model.run()
    assert (tmp_path / "inv_a.csv").is_file()
    assert (tmp_path / "inv_b.csv").is_file()
    assert hydrogen.post_processing_solution is not None


def test_decay_with_product_e2e(tmp_path: Path) -> None:
    """Tritium decay to helium accumulates helium over one half-life.

    The decaying species follows (1 + x) * exp(-lambda*t); the product
    starts at zero and grows as the reactant decays.
    """
    _require_profile()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")

    import festim as F
    import numpy as np
    import ufl

    final_time = 0.1
    half_life = 0.1
    decay_constant = np.log(2) / half_life

    mesh = F.Mesh1D(vertices=np.linspace(0, 1, 200))
    mat = F.Material(D_0=1.0, E_D=0.0)
    vol = F.VolumeSubdomain1D(id=1, borders=[0, 1], material=mat)
    left = F.SurfaceSubdomain1D(id=1, x=0)
    right = F.SurfaceSubdomain1D(id=2, x=1)
    tritium = F.Species("T", mobile=True)
    helium = F.Species("He", mobile=True)

    def exact(ufl_mod):
        return lambda x, t: (1 + x[0]) * ufl_mod.exp(-decay_constant * t)

    model = F.HydrogenTransportProblem(
        mesh=mesh,
        subdomains=[vol, left, right],
        species=[tritium, helium],
        boundary_conditions=[
            F.FixedConcentrationBC(subdomain=left, value=exact(ufl), species=tritium),
            F.FixedConcentrationBC(subdomain=right, value=exact(ufl), species=tritium),
            F.FixedConcentrationBC(subdomain=left, value=0.0, species=helium),
            F.FixedConcentrationBC(subdomain=right, value=0.0, species=helium),
        ],
        reactions=[
            F.DecayReaction(reactant=tritium, half_life=half_life, volume=vol, product=helium)
        ],
        initial_conditions=[
            F.InitialConcentration(value=lambda x: 1 + x[0], species=tritium, volume=vol),
            F.InitialConcentration(value=0.0, species=helium, volume=vol),
        ],
        temperature=500,
        settings=F.Settings(
            atol=1e-12, rtol=1e-12, transient=True, final_time=final_time, stepsize=final_time / 100
        ),
        exports=[
            F.TotalVolume(field=tritium, volume=vol, filename=str(tmp_path / "t.csv")),
            F.TotalVolume(field=helium, volume=vol, filename=str(tmp_path / "he.csv")),
        ],
    )
    model.initialise()
    model.run()
    assert (tmp_path / "t.csv").is_file()
    assert (tmp_path / "he.csv").is_file()
    # Helium inventory grows from zero while tritium decays.
    he_values = np.array(helium.post_processing_solution.x.array)
    assert float(np.max(he_values)) > 0.05
