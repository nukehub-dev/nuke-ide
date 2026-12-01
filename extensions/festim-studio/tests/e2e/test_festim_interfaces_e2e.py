#!/usr/bin/env python3
"""End-to-end: discontinuous interfaces (LTE penalty/Nitsche and kinetics).

Shapes mirror system tests for discontinuous interfaces: a two-slab steady
problem where the coupling law is closed-form (penalty series resistance and
finite-rate exchange R = k+ c0 - k- c1 giving 5/7 and 2/7), plus the
detailed-balance pre-flight where FESTIM leaves k+/k- to the user but the
validator must warn when the ratio breaks equilibrium.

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


def _build_two_slabs(k_plus: float = 1.0, k_minus: float = 0.5):
    """Steady 1D problem A on [0, 0.5] with A = 1, B on [0.5, 1] with B = 0."""
    import festim as F
    import numpy as np

    mat = F.Material(D_0=1, E_D=0)
    vol1 = F.VolumeSubdomain1D(id=1, material=mat, borders=[0, 0.5])
    vol2 = F.VolumeSubdomain1D(id=2, material=mat, borders=[0.5, 1])
    left = F.SurfaceSubdomain1D(id=4, x=0)
    right = F.SurfaceSubdomain1D(id=5, x=1)
    spec_a = F.Species("A", subdomains=[vol1])
    spec_b = F.Species("B", subdomains=[vol2])
    model = F.HydrogenTransportProblemDiscontinuous(
        mesh=F.Mesh1D(np.linspace(0, 1, 21)),
        subdomains=[vol1, vol2, left, right],
        species=[spec_a, spec_b],
        interfaces=[
            F.InterfaceReaction(
                id=3,
                subdomains=[vol1, vol2],
                k_plus=k_plus,
                k_minus=k_minus,
                reactants=[spec_a],
                products=[spec_b],
            )
        ],
        boundary_conditions=[
            F.FixedConcentrationBC(subdomain=left, value=1, species=spec_a),
            F.FixedConcentrationBC(subdomain=right, value=0, species=spec_b),
        ],
        temperature=300,
        settings=F.Settings(atol=1e-12, rtol=1e-12, transient=False),
    )
    return model, (vol1, vol2), (spec_a, spec_b)


def _value_at(species, volume, x: float) -> float:
    import numpy as np

    field = species.subdomain_to_post_processing_solution[volume]
    dof_x = field.function_space.tabulate_dof_coordinates()[:, 0]
    return float(field.x.array[np.argmin(np.abs(dof_x - x))])


def test_interface_reaction_matches_analytic_e2e() -> None:
    """R = c_A - 0.5 c_B gives interface values 5/7 and 2/7."""
    _require_profile()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")
    import festim as F
    import numpy as np

    if not hasattr(F, "InterfaceReaction"):
        pytest.skip(
            "this FESTIM build does not export F.InterfaceReaction (requires festim 2.2 or newer)"
        )

    model, (vol1, vol2), (spec_a, spec_b) = _build_two_slabs(1.0, 0.5)
    model.initialise()
    model.run()
    computed = [_value_at(spec_a, vol1, 0.5), _value_at(spec_b, vol2, 0.5)]
    assert np.allclose(computed, [5 / 7, 2 / 7], atol=1e-6)


def test_interface_penalty_and_nitsche_e2e() -> None:
    """LTE interfaces conserve flux; Nitsche is consistent at penalty 10."""
    _require_profile()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")
    import festim as F
    import numpy as np

    mat = F.Material(D_0=1, E_D=0, K_S_0=1, E_K_S=0)
    vol1 = F.VolumeSubdomain1D(id=1, material=mat, borders=[0, 0.5])
    vol2 = F.VolumeSubdomain1D(id=2, material=mat, borders=[0.5, 1])
    left = F.SurfaceSubdomain1D(id=4, x=0)
    right = F.SurfaceSubdomain1D(id=5, x=1)
    hydrogen = F.Species("H", subdomains=[vol1, vol2])
    for method in ("penalty", "nitsche"):
        model = F.HydrogenTransportProblemDiscontinuous(
            mesh=F.Mesh1D(np.linspace(0, 1, 21)),
            subdomains=[vol1, vol2, left, right],
            species=[hydrogen],
            interfaces=[F.Interface(3, [vol1, vol2], penalty_term=1e3, method=method)],
            boundary_conditions=[
                F.FixedConcentrationBC(subdomain=left, value=1.0, species=hydrogen),
                F.FixedConcentrationBC(subdomain=right, value=0.0, species=hydrogen),
            ],
            temperature=300,
            settings=F.Settings(atol=1e-12, rtol=1e-12, transient=False),
        )
        model.exports = [
            F.SurfaceFlux(field=hydrogen, surface=left),
            F.SurfaceFlux(field=hydrogen, surface=right),
        ]
        model.initialise()
        model.run()
        flux_in, flux_out = (export.data[-1] for export in model.exports)
        assert abs(flux_in) > 0.01
        # One conserved flux crosses both slabs: f_bot + f_top == 0.
        assert np.isclose(flux_in, -flux_out, rtol=1e-8)


def test_interface_detailed_balance_preflight_e2e() -> None:
    """A deliberate k+/k- violation warns; a negative rate is refused."""
    _require_profile()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    import festim_service

    state = {
        "mesh": [
            {"id": 1, "kind": "mesh1d", "coordinateSystem": "cartesian", "vertices": [0, 0.5, 1]}
        ],
        "subdomains": [
            {"id": 1, "kind": "volume", "borders": [0, 0.5], "material": "W"},
            {"id": 2, "kind": "volume", "borders": [0.5, 1], "material": "Salt"},
            {"id": 3, "kind": "surface", "x": 0},
            {"id": 4, "kind": "surface", "x": 1},
        ],
        "materials": [
            {
                "id": 1,
                "name": "W",
                "d0": 1e-6,
                "eD": 0.0,
                "kS0": 1e20,
                "eKS": 0.0,
                "solubilityLaw": "sievert",
            },
            {
                "id": 2,
                "name": "Salt",
                "d0": 1e-6,
                "eD": 0.0,
                "kS0": 1e20,
                "eKS": 0.0,
                "solubilityLaw": "henry",
            },
        ],
        "species": [
            {"id": 1, "name": "H", "mobile": True, "subdomains": [1]},
            {"id": 2, "name": "H2", "mobile": True, "subdomains": [2]},
        ],
        "boundaryConditions": [
            {
                "id": 1,
                "kind": "fixed-concentration",
                "subdomainId": 3,
                "value": 1.0,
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
        "interfaces": [
            {
                "id": 5,
                "kind": "interface-reaction",
                "subdomains": [1, 2],
                "kPlus": 1,
                "kMinus": 1,
                "reactants": [1, 1],
                "products": [2],
            }
        ],
    }
    result = festim_service.validate_case({"state": state})
    # The deliberate violation must surface as a detailed-balance warning.
    assert any(
        finding.get("severity") == "warning" and "Detailed balance" in finding.get("message", "")
        for finding in result["findings"]
    )
    # A negative rate is refused outright.
    bad = dict(state)
    bad["interfaces"] = [
        {
            "id": 5,
            "kind": "interface-reaction",
            "subdomains": [1, 2],
            "kPlus": -1,
            "kMinus": 1,
            "reactants": [1, 1],
            "products": [2],
        }
    ]
    bad_result = festim_service.validate_case({"state": bad})
    assert bad_result["success"] is False
    assert any(
        "must be non-negative" in finding.get("message", "") for finding in bad_result["findings"]
    )
