#!/usr/bin/env python3
# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
"""Codegen contract for the simple-permeation starter template."""

from __future__ import annotations

import sys
from pathlib import Path

# Ensure the service modules are importable.
_SERVICE_DIR = Path(__file__).parent.parent.parent / "python"
sys.path.insert(0, str(_SERVICE_DIR))

import festim_service  # noqa: E402

_THICKNESS = 3e-4
_VERTICES = [(_THICKNESS * index) / 200 for index in range(201)]


def _simple_permeation_state() -> dict:
    """State mirroring the shipped simple-permeation template defaults."""
    return {
        "metadata": {"name": "Simple permeation — 1D slab"},
        "mesh": [
            {
                "id": 1,
                "kind": "mesh1d",
                "coordinateSystem": "cartesian",
                "meshDimension": 1,
                "vertices": _VERTICES,
            }
        ],
        "subdomains": [
            {"id": 1, "kind": "volume", "borders": [0, _THICKNESS], "materialId": 1},
            {"id": 1, "kind": "surface", "x": 0},
            {"id": 2, "kind": "surface", "x": _THICKNESS},
        ],
        "materials": [{"id": 1, "name": "Tungsten", "d0": 1.9e-7, "eD": 0.2}],
        "species": [{"id": 1, "name": "H", "mobile": True}],
        "initialConditions": [
            {"id": 1, "kind": "concentration", "volumeId": 1, "speciesId": 1, "value": 0}
        ],
        "temperature": [{"id": 1, "kind": "constant", "value": 500}],
        "settings": {
            "atol": 1e-2,
            "rtol": 1e-10,
            "maxIterations": 10,
            "transient": True,
            "finalTime": 100,
            "elementDegree": 1,
            "stepsize": {"initialValue": 0.05},
        },
        "boundaryConditions": [
            {
                "id": 1,
                "kind": "sievert",
                "subdomainId": 1,
                "speciesId": 1,
                "s0": 4.02e21,
                "eS": 1.04,
                "pressure": 100,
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
                "kind": "SurfaceFlux",
                "speciesId": 1,
                "surfaceId": 2,
                "filename": "permeation_flux.csv",
            }
        ],
    }


def test_simple_permeation_codegen() -> None:
    """The run-path codegen emits both BCs, the flux export, and no placeholder."""
    result = festim_service.generate_model_py({"state": _simple_permeation_state()})
    assert result["success"] is True
    model_py = str(result["modelPy"])
    assert "F.Mesh1D" in model_py
    assert "F.SievertsBC" in model_py
    assert "S_0=4.02e+21" in model_py
    assert "E_S=1.04" in model_py
    assert "pressure=100" in model_py
    assert "F.FixedConcentrationBC" in model_py
    assert "F.SurfaceFlux" in model_py
    assert "permeation_flux.csv" in model_py
    assert "F.Stepsize(initial_value=0.05)" in model_py
    assert "final_time=100" in model_py
    assert "NotImplementedError" not in model_py
    assert "unsupported placeholder" not in model_py.lower()
