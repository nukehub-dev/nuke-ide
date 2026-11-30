#!/usr/bin/env python3
# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
"""Codegen contract for the permeation-barrier starter template."""

from __future__ import annotations

import sys
from pathlib import Path

# Ensure the service modules are importable.
_SERVICE_DIR = Path(__file__).parent.parent.parent / "python"
sys.path.insert(0, str(_SERVICE_DIR))

import festim_service  # noqa: E402

_BARRIER = 1e-6
_SUBSTRATE_START = _BARRIER
_SUBSTRATE_END = 3.001e-3
_TOTAL = 3.002e-3
_MILESTONES = [100, 17000, 800000]


def _block(start: float, end: float, count: int = 50) -> list[float]:
    """Uniform block with pinned endpoints, mirroring the template helper."""
    block = [start + ((end - start) * index) / (count - 1) for index in range(count)]
    block[0] = start
    block[-1] = end
    return block


_VERTICES = (
    _block(0, _SUBSTRATE_START)
    + _block(_SUBSTRATE_START, _SUBSTRATE_END)[1:]
    + _block(_SUBSTRATE_END, _TOTAL)[1:]
)


def _permeation_barrier_state() -> dict:
    """State mirroring the shipped permeation-barrier template defaults."""
    return {
        "metadata": {"name": "Permeation barrier — 1D multilayer"},
        "mesh": [
            {
                "id": 1,
                "kind": "mesh1d",
                "coordinateSystem": "cartesian",
                "meshDimension": 1,
                "vertices": _VERTICES,
            }
        ],
        "materials": [
            {
                "id": 1,
                "name": "Barrier",
                "d0": 1e-8,
                "eD": 0.39,
                "kS0": 1e22,
                "eKS": 1.04,
                "solubilityLaw": "sievert",
            },
            {
                "id": 2,
                "name": "Tungsten",
                "d0": 4.1e-7,
                "eD": 0.39,
                "kS0": 1.87e24,
                "eKS": 1.04,
                "solubilityLaw": "sievert",
            },
        ],
        "subdomains": [
            {"id": 1, "kind": "volume", "borders": [0, _SUBSTRATE_START], "materialId": 1},
            {
                "id": 2,
                "kind": "volume",
                "borders": [_SUBSTRATE_START, _SUBSTRATE_END],
                "materialId": 2,
            },
            {"id": 3, "kind": "volume", "borders": [_SUBSTRATE_END, _TOTAL], "materialId": 1},
            {"id": 5, "kind": "surface", "x": 0},
            {"id": 6, "kind": "surface", "x": _TOTAL},
        ],
        "species": [{"id": 1, "name": "H", "mobile": True, "subdomains": [1, 2, 3]}],
        "initialConditions": [
            {"id": 1, "kind": "concentration", "volumeId": 1, "speciesId": 1, "value": 0},
            {"id": 2, "kind": "concentration", "volumeId": 2, "speciesId": 1, "value": 0},
            {"id": 3, "kind": "concentration", "volumeId": 3, "speciesId": 1, "value": 0},
        ],
        "temperature": [{"id": 1, "kind": "constant", "value": 600}],
        "problemKind": "discontinuous",
        "discontinuousProblem": [{"id": 1, "name": "Barrier interfaces"}],
        "interfaces": [
            {
                "id": 3,
                "name": "barrier_left_tungsten",
                "subdomains": [1, 2],
                "mode": "lte",
                "method": "penalty",
                "penaltyTerm": 1e10,
            },
            {
                "id": 4,
                "name": "tungsten_barrier_right",
                "subdomains": [2, 3],
                "mode": "lte",
                "method": "penalty",
                "penaltyTerm": 1e10,
            },
        ],
        "settings": {
            "transient": True,
            "finalTime": 8e5,
            "atol": 1,
            "rtol": 1e-9,
            "maxIterations": 10,
            "elementDegree": 1,
            "stepsize": {
                "initialValue": 5,
                "growthFactor": 1.1,
                "cutbackFactor": 0.9,
                "targetNbIterations": 4,
                "milestones": list(_MILESTONES),
            },
        },
        "boundaryConditions": [
            {
                "id": 1,
                "kind": "sievert",
                "subdomainId": 5,
                "speciesId": 1,
                "s0": 1e22,
                "eS": 1.04,
                "pressure": 100,
            },
            {
                "id": 2,
                "kind": "fixed-concentration",
                "subdomainId": 6,
                "speciesId": 1,
                "value": 0,
            },
        ],
        "exports": [
            {
                "id": 1,
                "kind": "SurfaceFlux",
                "speciesId": 1,
                "surfaceId": 6,
                "filename": "permeation_flux.csv",
            },
            {
                "id": 2,
                "kind": "SpeciesExport",
                "speciesId": 1,
                "subdomainId": 1,
                "filename": "hydrogen_barrier_left.vtkhdf",
                "format": "vtkhdf",
            },
            {
                "id": 3,
                "kind": "SpeciesExport",
                "speciesId": 1,
                "subdomainId": 2,
                "filename": "hydrogen_tungsten.vtkhdf",
                "format": "vtkhdf",
            },
            {
                "id": 4,
                "kind": "SpeciesExport",
                "speciesId": 1,
                "subdomainId": 3,
                "filename": "hydrogen_barrier_right.vtkhdf",
                "format": "vtkhdf",
            },
            {
                "id": 5,
                "kind": "Profile1D",
                "speciesId": 1,
                "subdomainId": 1,
                "times": list(_MILESTONES),
            },
            {
                "id": 6,
                "kind": "Profile1D",
                "speciesId": 1,
                "subdomainId": 2,
                "times": list(_MILESTONES),
            },
            {
                "id": 7,
                "kind": "Profile1D",
                "speciesId": 1,
                "subdomainId": 3,
                "times": list(_MILESTONES),
            },
        ],
    }


def test_permeation_barrier_state_validates() -> None:
    """The starter state passes the backend validator without findings."""
    result = festim_service.validate_case({"state": _permeation_barrier_state()})
    assert result["success"] is True
    assert result["valid"] is True, result["findings"]


def test_permeation_barrier_codegen() -> None:
    """The run-path codegen emits three volumes, two interfaces, and the exports."""
    result = festim_service.generate_model_py({"state": _permeation_barrier_state()})
    assert result["success"] is True
    model_py = str(result["modelPy"])

    assert "F.Mesh1D" in model_py
    assert "F.VolumeSubdomain1D(id=1" in model_py
    assert "F.VolumeSubdomain1D(id=2" in model_py
    assert "F.VolumeSubdomain1D(id=3" in model_py
    assert "F.HydrogenTransportProblemDiscontinuous" in model_py

    assert "F.Interface(id=3, subdomains=[vol_1, vol_2]" in model_py
    assert "F.Interface(id=4, subdomains=[vol_2, vol_3]" in model_py
    assert "penalty_term=10000000000" in model_py

    assert "F.SievertsBC" in model_py
    assert "S_0=1e+22" in model_py
    assert "E_S=1.04" in model_py
    assert "pressure=100" in model_py
    assert "F.FixedConcentrationBC" in model_py
    assert "value=0" in model_py

    assert "F.SurfaceFlux" in model_py
    assert "permeation_flux.csv" in model_py
    assert "F.SpeciesExport(filename='hydrogen_barrier_left.vtkhdf'" in model_py
    assert "subdomain=vol_1" in model_py
    assert "subdomain=vol_2" in model_py
    assert "subdomain=vol_3" in model_py
    assert "F.Profile1DExport(field=H, subdomain=vol_1, times=[100, 17000, 800000])" in model_py
    assert "F.Profile1DExport(field=H, subdomain=vol_2, times=[100, 17000, 800000])" in model_py
    assert "F.Profile1DExport(field=H, subdomain=vol_3, times=[100, 17000, 800000])" in model_py

    assert "final_time=800000" in model_py
    assert "F.Stepsize(initial_value=5, growth_factor=1.1, cutback_factor=0.9" in model_py
    assert "target_nb_iterations=4" in model_py
    assert "milestones=[100.0, 17000.0, 800000.0]" in model_py
    assert "NotImplementedError" not in model_py
    assert "unsupported placeholder" not in model_py.lower()
