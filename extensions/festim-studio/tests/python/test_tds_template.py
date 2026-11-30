#!/usr/bin/env python3
# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
"""Codegen and validation contract for the two-trap TDS starter template."""

from __future__ import annotations

import sys
from pathlib import Path

# Ensure the service modules are importable.
_SERVICE_DIR = Path(__file__).parent.parent.parent / "python"
sys.path.insert(0, str(_SERVICE_DIR))

import festim_service  # noqa: E402

AVOGADRO = 6.02214076e23
W_ATOM_DENSITY = 6.3e28 / AVOGADRO
TRAP1_FRACTION = 1.3e-3
TRAP2_FRACTION = 4e-4
INCIDENT_FLUX = 2.5e19 / AVOGADRO
IMPLANT_RANGE = 4.5e-9
IMPLANT_WIDTH = 2.5e-9
THICKNESS = 20e-6
IMPLANT_TIME = 400
START_TDS = 450
FINAL_TIME = 500
PROFILE_TIMES = [IMPLANT_TIME, START_TDS, FINAL_TIME]

TRAP_K0 = 4.1e-7 / ((1.1e-10) ** 2 * 6 * W_ATOM_DENSITY)


def _block(start: float, end: float, count: int) -> list[float]:
    """Uniform block with pinned endpoints, mirroring the template helper."""
    block = [start + ((end - start) * index) / (count - 1) for index in range(count)]
    block[0] = start
    block[-1] = end
    return block


_VERTICES = _block(0, 30e-9, 200) + _block(30e-9, 3e-6, 300)[1:] + _block(3e-6, THICKNESS, 200)[1:]

_SOURCE_EXPR = (
    f"ufl.conditional(t <= {IMPLANT_TIME}, {INCIDENT_FLUX!r}, 0)"
    f" * (1 / ({IMPLANT_WIDTH!r} * ufl.sqrt(2 * ufl.pi)))"
    f" * ufl.exp(-0.5 * ((x[0] - {IMPLANT_RANGE!r}) / {IMPLANT_WIDTH!r}) ** 2)"
)


def _tds_state() -> dict:
    """State mirroring the shipped two-trap TDS template defaults."""
    return {
        "metadata": {"name": "1D TDS — tungsten with two traps"},
        "mesh": [
            {
                "id": 1,
                "kind": "mesh1d",
                "coordinateSystem": "cartesian",
                "meshDimension": 1,
                "vertices": _VERTICES,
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
            {"id": 4, "name": "empty_trap1", "n": TRAP1_FRACTION * W_ATOM_DENSITY, "others": [2]},
            {"id": 5, "name": "empty_trap2", "n": TRAP2_FRACTION * W_ATOM_DENSITY, "others": [3]},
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
                "eP": 0.87,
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
                "value": {"kind": "callable", "args": ["x", "t"], "expr": _SOURCE_EXPR},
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
                "expr": f"300 if t <= {START_TDS} else 300 + 8 * (t - {START_TDS})",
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
                "milestones": list(PROFILE_TIMES),
            },
        },
        "boundaryConditions": [
            {
                "id": 1,
                "kind": "fixed-concentration",
                "subdomainId": 1,
                "speciesId": 1,
                "value": 0,
            },
            {
                "id": 2,
                "kind": "fixed-concentration",
                "subdomainId": 2,
                "speciesId": 1,
                "value": 0,
            },
        ],
        "exports": [
            {
                "id": 1,
                "kind": "TotalVolume",
                "speciesId": 1,
                "volumeId": 1,
                "filename": "mobile_H_inventory.csv",
            },
            {
                "id": 2,
                "kind": "TotalVolume",
                "speciesId": 2,
                "volumeId": 1,
                "filename": "trapped_H1_inventory.csv",
            },
            {
                "id": 3,
                "kind": "TotalVolume",
                "speciesId": 3,
                "volumeId": 1,
                "filename": "trapped_H2_inventory.csv",
            },
            {
                "id": 4,
                "kind": "SurfaceFlux",
                "speciesId": 1,
                "surfaceId": 1,
                "filename": "left_flux.csv",
            },
            {
                "id": 5,
                "kind": "SurfaceFlux",
                "speciesId": 1,
                "surfaceId": 2,
                "filename": "right_flux.csv",
            },
            {
                "id": 6,
                "kind": "Profile1D",
                "speciesId": 1,
                "subdomainId": 1,
                "times": list(PROFILE_TIMES),
            },
            {
                "id": 7,
                "kind": "Profile1D",
                "speciesId": 2,
                "subdomainId": 1,
                "times": list(PROFILE_TIMES),
            },
            {
                "id": 8,
                "kind": "Profile1D",
                "speciesId": 3,
                "subdomainId": 1,
                "times": list(PROFILE_TIMES),
            },
        ],
    }


def test_tds_state_validates() -> None:
    """The two-trap starter passes the backend validator without findings."""
    result = festim_service.validate_case({"state": _tds_state()})
    assert result["success"] is True
    assert result["valid"] is True, result["findings"]


def test_tds_codegen() -> None:
    """The run-path codegen emits every two-trap TDS section and export."""
    result = festim_service.generate_model_py({"state": _tds_state()})
    assert result["success"] is True
    model_py = str(result["modelPy"])

    assert "import ufl" in model_py
    assert "empty_trap1 = F.ImplicitSpecies(" in model_py
    assert "others=[trapped_H1]" in model_py
    assert "empty_trap2 = F.ImplicitSpecies(" in model_py
    assert "others=[trapped_H2]" in model_py

    assert "F.ArrheniusReaction(reactant=[H, empty_trap1], product=trapped_H1" in model_py
    assert "F.ArrheniusReaction(reactant=[H, empty_trap2], product=trapped_H2" in model_py
    assert "p_0=10000000000000.0" in model_py
    assert "E_p=0.87" in model_py
    assert "E_p=1.0" in model_py

    assert "F.ParticleSource(value=lambda x, t: ufl.conditional(t <= 400" in model_py
    assert "ufl.exp" in model_py
    assert "temperature = lambda t: 300 if t <= 450 else 300 + 8 * (t - 450)" in model_py

    assert model_py.count("F.TotalVolume(") == 3
    assert model_py.count("F.SurfaceFlux(") == 2
    assert model_py.count("F.Profile1DExport(") == 3
    assert "F.Profile1DExport(field=H, subdomain=vol_1, times=[400, 450, 500])" in model_py
    assert "F.Profile1DExport(field=trapped_H1, subdomain=vol_1, times=[400, 450, 500])" in model_py
    assert "F.Profile1DExport(field=trapped_H2, subdomain=vol_1, times=[400, 450, 500])" in model_py
    assert "F.SurfaceFlux(field=H, surface=surf_1, filename='left_flux.csv')" in model_py
    assert "F.SurfaceFlux(field=H, surface=surf_2, filename='right_flux.csv')" in model_py

    assert "final_time=500" in model_py
    assert "milestones=[400.0, 450.0, 500.0]" in model_py
    assert "max_stepsize=0.5" in model_py
