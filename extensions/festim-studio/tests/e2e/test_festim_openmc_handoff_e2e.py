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
"""End-to-end: OpenMC run -> tally mapper -> FESTIM source descriptors.

Full-profile path: a tiny OpenMC eigenvalue run writes a statepoint, the
handoff preview reads its tallies into ``ParticleSource``/``HeatSource``
value descriptors, the apply step writes ``model.py`` plus the patched
project copy, and the patched state generates the ``ParticleSource(value=...)``
line, the ``HeatSource`` preset, and the ``read_function_from_file``
temperature import.

Gates:
    NUKE_TEST_PYTHON    Full-dependency Python environment.
    NUKE_E2E_FESTIM     Set to ``1`` to enable FESTIM end-to-end runs.
    OPENMC_CROSS_SECTIONS   Path to ``cross_sections.xml`` for the OpenMC run.

Skips cleanly in the minimal profile (pytest + numpy only).
"""

from __future__ import annotations

import json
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
        if not os.environ.get("OPENMC_CROSS_SECTIONS"):
            pytest.skip("OPENMC_CROSS_SECTIONS not set — OpenMC e2e requires cross sections")
        return
    except ImportError:
        pass
    if not os.environ.get("NUKE_TEST_PYTHON"):
        pytest.skip(
            "NUKE_TEST_PYTHON not set — e2e requires the full-dependency Python environment"
        )
    if os.environ.get("NUKE_E2E_FESTIM") != "1":
        pytest.skip("NUKE_E2E_FESTIM not set to 1 — FESTIM e2e is opt-in")
    if not os.environ.get("OPENMC_CROSS_SECTIONS"):
        pytest.skip("OPENMC_CROSS_SECTIONS not set — OpenMC e2e requires cross sections")


def _handoff_state() -> dict:
    """A minimal 1D case state (single volume, analytic T)."""
    return {
        "mesh": [{"id": 1, "kind": "mesh1d", "coordinateSystem": "cartesian", "vertices": [0, 1]}],
        "subdomains": [
            {"id": 1, "kind": "volume", "borders": [0, 1], "material": "W"},
            {"id": 2, "kind": "surface", "x": 0},
            {"id": 3, "kind": "surface", "x": 1},
        ],
        "materials": [{"id": 1, "name": "W", "d0": 1e-6, "eD": 0.5}],
        "species": [{"id": 1, "name": "H", "mobile": True}],
        "temperature": [{"id": 1, "kind": "constant", "value": 500}],
    }


def test_openmc_run_maps_to_particle_source_descriptors(tmp_path: Path) -> None:
    """A real OpenMC run's flux tally becomes a ParticleSource descriptor."""
    _require_profile()
    openmc = pytest.importorskip("openmc")
    import openmc_handoff

    fuel = openmc.Material(name="fuel")
    fuel.set_density("g/cm3", 10.4)
    fuel.add_nuclide("U235", 0.03)
    fuel.add_nuclide("U238", 0.97)
    fuel.add_nuclide("O16", 2.0)
    fuel.volume = 3.14159265 * 0.40**2 * 1.0

    clad = openmc.Material(name="clad")
    clad.set_density("g/cm3", 6.5)
    clad.add_element("Zr", 1.0)

    moderator = openmc.Material(name="moderator")
    moderator.set_density("g/cm3", 1.0)
    moderator.add_element("H", 2.0)
    moderator.add_nuclide("O16", 1.0)

    materials = openmc.Materials([fuel, clad, moderator])

    fuel_cyl = openmc.ZCylinder(r=0.40)
    clad_cyl = openmc.ZCylinder(r=0.50)
    box = openmc.model.RectangularPrism(1.26, 1.26, boundary_type="reflective")
    z_lo = openmc.ZPlane(z0=-0.5, boundary_type="reflective")
    z_hi = openmc.ZPlane(z0=0.5, boundary_type="reflective")

    fuel_cell = openmc.Cell(fill=fuel, region=-fuel_cyl & +z_lo & -z_hi)
    clad_cell = openmc.Cell(fill=clad, region=+fuel_cyl & -clad_cyl & +z_lo & -z_hi)
    moderator_cell = openmc.Cell(fill=moderator, region=+clad_cyl & -box & +z_lo & -z_hi)
    geometry = openmc.Geometry([fuel_cell, clad_cell, moderator_cell])

    settings = openmc.Settings()
    settings.run_mode = "eigenvalue"
    settings.particles = 300
    settings.inactive = 4
    settings.batches = 12
    settings.source = openmc.IndependentSource(space=openmc.stats.Point((0.0, 0.0, 0.0)))

    flux_tally = openmc.Tally(name="flux_tally")
    flux_tally.scores = ["flux"]
    flux_tally.filters = [openmc.CellFilter([fuel_cell.id])]
    flux_tally.estimator = "tracklength"

    heat_tally = openmc.Tally(name="heat_tally")
    heat_tally.scores = ["heating"]
    heat_tally.filters = [openmc.CellFilter([fuel_cell.id])]
    heat_tally.estimator = "tracklength"

    model = openmc.Model(geometry=geometry, materials=materials, settings=settings)
    model.tallies = openmc.Tallies([flux_tally, heat_tally])

    model_dir = tmp_path / "openmc"
    model_dir.mkdir(parents=True, exist_ok=True)
    model.export_to_xml(model_dir)
    openmc.run(cwd=model_dir)
    statepoints = sorted(model_dir.glob("statepoint*.h5"))
    assert statepoints, list(model_dir.iterdir())

    result = openmc_handoff.preview_handoff(
        {
            "state": _handoff_state(),
            "openmcStatepointPath": str(statepoints[-1]),
            "includeTritiumPreset": True,
        }
    )
    assert result["success"] is True, result
    descriptors = result["sourceDescriptors"]
    kinds = {(d["kind"], d.get("score")) for d in descriptors}
    assert ("particle", "flux") in kinds or ("particle", None) in kinds, descriptors
    assert ("heat", "heating") in kinds or ("heat", None) in kinds, descriptors
    assert any(d.get("source") == "tritium-preset" for d in descriptors)
    assert "ParticleSource(value=" in result["modelPyPatch"]
    assert "HeatSource(value=" in result["modelPyPatch"]

    applied = openmc_handoff.apply_handoff(
        {
            "state": _handoff_state(),
            "openmcStatepointPath": str(statepoints[-1]),
            "workingDirectory": str(tmp_path / "handoff"),
            "checkpoint": {"filename": "state.h5", "backend": "h5py", "meshId": 1},
        }
    )
    assert applied["success"] is True, applied
    assert len(applied["changedPaths"]) == 2
    assert "read_function_from_file" in applied["modelPyPatch"]

    patched_files = sorted((tmp_path / "handoff").glob("*.patched.nuke-festim"))
    assert patched_files
    patched_state = json.loads(patched_files[0].read_text(encoding="utf-8"))["state"]
    import festim_service

    generated = festim_service.generate_model_py({"state": patched_state})
    assert generated["success"] is True
    model_py = str(generated["modelPy"])
    assert "ParticleSource(value=" in model_py
    assert "HeatSource(value=" in model_py or "HeatSource" in model_py
    assert "read_function_from_file" in model_py
