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
"""Tests for the OpenMC statepoint to foamForNuclear nuclear-data handoff."""

from __future__ import annotations

import json
import math
import os
import sys
from pathlib import Path

import pytest

_SERVICE_DIR = Path(__file__).parent.parent.parent / "python"
sys.path.insert(0, str(_SERVICE_DIR))

import ffn_service  # noqa: E402

FFN_GATE = os.environ.get("NUKE_E2E_FFN") == "1"
STATEPOINT_PATH = os.environ.get("NUKE_E2E_FFN_OPENMC_STATEPOINT")
MODEL_DIRECTORY = os.environ.get("NUKE_E2E_FFN_OPENMC_MODEL")
HANDOFF_GATE = bool(FFN_GATE and STATEPOINT_PATH and MODEL_DIRECTORY)


def _codes(result: dict) -> list[str]:
    return [str(finding.get("code", "")) for finding in result.get("findings", [])]


def _paths(result: dict) -> list[str]:
    return [str(finding.get("path", "")) for finding in result.get("findings", [])]


def _write_project(tmp_path: Path, name: str = "guided") -> Path:
    project = tmp_path / f"{name}.nuke-openfoam"
    project.write_text(
        json.dumps({"version": "0.1.0", "state": ffn_service.default_state()}),
        encoding="utf-8",
    )
    return project


def _valid_request(tmp_path: Path) -> dict:
    project = _write_project(tmp_path)
    statepoint = tmp_path / "statepoint.10.h5"
    statepoint.write_bytes(b"")
    model = tmp_path / "openmc"
    model.mkdir(exist_ok=True)
    (model / "model.xml").write_text("<model/>", encoding="utf-8")
    return {
        "projectFile": str(project),
        "statepointPath": str(statepoint),
        "modelDirectory": str(model),
        "energyGroups": [0, 0.625, 20e6],
        "delayedGroups": [1, 2, 3, 4, 5, 6],
        "zones": [
            {"domain": "Fuel", "zone": "fuel", "fuelFraction": 1},
            {"domain": "Cladding", "zone": "cladding", "fuelFraction": 0},
            {"domain": "Water", "zone": "water", "fuelFraction": 0},
        ],
    }


def _handoff_request(project: Path) -> dict:
    return {
        "projectFile": str(project),
        "statepointPath": str(STATEPOINT_PATH),
        "modelDirectory": str(MODEL_DIRECTORY),
        "energyGroups": [0, 0.625, 20e6],
        "delayedGroups": [1, 2, 3, 4, 5, 6],
        "zones": [
            {"domain": "Fuel", "zone": "fuel", "fuelFraction": 1},
            {"domain": "Cladding", "zone": "cladding", "fuelFraction": 0},
            {"domain": "Water", "zone": "water", "fuelFraction": 0},
        ],
    }


class _Entity:
    """Named OpenMC entity stand-in."""

    def __init__(self, name: str):
        self.name = name


class _Geometry:
    """OpenMC geometry stand-in with named domain collections."""

    def __init__(self, cells=(), materials=(), universes=()):
        self._collections = {
            "cell": list(cells),
            "material": list(materials),
            "universe": list(universes),
        }

    def get_all_cells(self):
        return dict(enumerate(self._collections["cell"]))

    def get_all_materials(self):
        return dict(enumerate(self._collections["material"]))

    def get_all_universes(self):
        return dict(enumerate(self._collections["universe"]))


class _Model:
    """OpenMC model stand-in exposing geometry."""

    def __init__(self, geometry: _Geometry):
        self.geometry = geometry


def test_missing_handoff_fields_report_structured_findings() -> None:
    """Missing project, statepoint, model, groups, and zones are reported together."""
    result = ffn_service.preview_openmc_nuclear_data({})
    assert result["success"] is False
    assert result["zones"] == []
    codes = _codes(result)
    assert "openfoam.missing-project" in codes
    assert codes.count("openfoam.invalid-openmc-request") == 5
    assert "statepointPath" in _paths(result)
    assert "modelDirectory" in _paths(result)
    assert "energyGroups" in _paths(result)
    assert "delayedGroups" in _paths(result)
    assert "zones" in _paths(result)
    assert "changedPaths" not in result


def test_energy_group_edges_must_be_finite_and_increasing(tmp_path: Path) -> None:
    """Group edges are checked before any OpenMC import."""
    request = _valid_request(tmp_path)
    for edges in ([0], [0, 0, 20e6], [0, math.inf], [20e6, 0]):
        request["energyGroups"] = edges
        result = ffn_service.preview_openmc_nuclear_data(request)
        assert result["success"] is False
        assert "openfoam.invalid-openmc-request" in _codes(result)
        assert "energyGroups" in _paths(result)


def test_delayed_groups_must_be_positive_unique_integers(tmp_path: Path) -> None:
    """Delayed groups reject zero, duplicates, and non-integers."""
    request = _valid_request(tmp_path)
    for groups in ([0, 1], [1, 1], [1, 2.5], []):
        request["delayedGroups"] = groups
        result = ffn_service.preview_openmc_nuclear_data(request)
        assert result["success"] is False
        assert "openfoam.invalid-openmc-request" in _codes(result)
        assert any(path.startswith("delayedGroups") for path in _paths(result))


def test_duplicate_zone_and_invalid_fuel_fraction(tmp_path: Path) -> None:
    """Zone names are unique and fuel fractions stay within 0 and 1."""
    request = _valid_request(tmp_path)
    request["zones"][1]["zone"] = request["zones"][0]["zone"]
    request["zones"][2]["fuelFraction"] = 1.5
    result = ffn_service.preview_openmc_nuclear_data(request)
    assert result["success"] is False
    assert "openfoam.invalid-openmc-request" in _codes(result)
    assert "zones[1].zone" in _paths(result)
    assert "zones[2].fuelFraction" in _paths(result)

    request = _valid_request(tmp_path)
    request["zones"][0]["fuelFraction"] = -0.1
    assert "zones[0].fuelFraction" in _paths(ffn_service.preview_openmc_nuclear_data(request))


def test_invalid_domain_type_and_state_name(tmp_path: Path) -> None:
    """Unknown domain kinds and empty state names are rejected."""
    request = _valid_request(tmp_path)
    request["zones"][0]["domainType"] = "mesh"
    request["stateName"] = "  "
    request["scatteringMatrixNumber"] = 7
    request["isPrompt"] = "yes"
    result = ffn_service.preview_openmc_nuclear_data(request)
    codes = _codes(result)
    assert codes.count("openfoam.invalid-openmc-request") >= 4
    assert "zones[0].domainType" in _paths(result)
    assert "stateName" in _paths(result)
    assert "scatteringMatrixNumber" in _paths(result)
    assert "isPrompt" in _paths(result)


def test_missing_project_statepoint_and_model_paths(tmp_path: Path) -> None:
    """Filesystem failures use the handoff finding codes."""
    request = _valid_request(tmp_path)
    request["projectFile"] = str(tmp_path / "missing.nuke-openfoam")
    result = ffn_service.preview_openmc_nuclear_data(request)
    assert "openfoam.missing-project" in _codes(result)

    request = _valid_request(tmp_path)
    request["statepointPath"] = str(tmp_path / "missing-statepoint.h5")
    result = ffn_service.preview_openmc_nuclear_data(request)
    assert "openfoam.openmc-read-failed" in _codes(result)

    request = _valid_request(tmp_path)
    request["modelDirectory"] = str(tmp_path / "missing-model")
    result = ffn_service.preview_openmc_nuclear_data(request)
    assert "openfoam.openmc-model" in _codes(result)


def test_missing_openmc_and_ffn_dependencies(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Absent runtimes return install guidance instead of raising."""
    request = _valid_request(tmp_path)
    monkeypatch.setattr(ffn_service, "_module_available", lambda name: name != "openmc")
    result = ffn_service.preview_openmc_nuclear_data(request)
    assert result["success"] is False
    assert "openfoam.missing-openmc" in _codes(result)

    monkeypatch.setattr(ffn_service, "_module_available", lambda name: name != "foamForNuclear")
    result = ffn_service.preview_openmc_nuclear_data(request)
    assert result["success"] is False
    assert "openfoam.missing-ffn" in _codes(result)

    monkeypatch.setattr(ffn_service, "_module_available", lambda name: False)
    result = ffn_service.apply_openmc_nuclear_data(request)
    assert result["success"] is False
    assert {"openfoam.missing-openmc", "openfoam.missing-ffn"} <= set(_codes(result))
    assert result["changedPaths"] == []


def test_state_validation_accepts_openmc_provenance() -> None:
    """Provenance with non-empty paths validates; empty paths and wrong sources fail."""
    state = ffn_service.default_state()
    state["nuclearData"]["provenance"] = {
        "source": "openmc",
        "statepointPath": "/workspace/openmc/statepoint.10.h5",
        "modelDirectory": "/workspace/openmc",
        "stateName": "openmc",
    }
    assert ffn_service._validate_state(state) == []

    state["nuclearData"]["provenance"] = {
        "source": "serpent",
        "statepointPath": " ",
        "modelDirectory": "",
        "stateName": "",
    }
    findings = ffn_service._validate_state(state)
    assert len(findings) == 4
    assert all(finding["code"] == "openfoam.invalid-nuclear-data" for finding in findings)
    assert {finding["path"] for finding in findings} == {
        "nuclearData.provenance.source",
        "nuclearData.provenance.statepointPath",
        "nuclearData.provenance.modelDirectory",
        "nuclearData.provenance.stateName",
    }


def test_unknown_and_ambiguous_domain_resolution() -> None:
    """Domain resolution refuses unknown names and ambiguous auto-detection."""
    model = _Model(_Geometry(cells=[_Entity("Fuel")], materials=[_Entity("Fuel")]))
    with pytest.raises(ffn_service._HandoffError) as error:
        ffn_service._resolve_openmc_domains(
            model, [{"domain": "Fuel", "zone": "fuel", "fuelFraction": 1}]
        )
    assert error.value.code == "openfoam.openmc-model"
    assert "matches" in str(error.value)

    with pytest.raises(ffn_service._HandoffError) as error:
        ffn_service._resolve_openmc_domains(
            model, [{"domain": "Missing", "zone": "fuel", "fuelFraction": 1}]
        )
    assert error.value.code == "openfoam.openmc-model"

    resolved = ffn_service._resolve_openmc_domains(
        model,
        [
            {
                "domain": "Fuel",
                "domainType": "material",
                "zone": "fuel",
                "fuelFraction": 1,
            }
        ],
    )
    assert resolved[0][0]["domainType"] == "material"
    assert resolved[0][1].name == "Fuel"


def test_dispatch_accepts_handoff_aliases() -> None:
    """The operation aliases route to the same validation."""
    for operation in ("previewOpenMcHandoff", "applyOpenMcHandoff"):
        result = ffn_service.dispatch({"operation": operation})
        assert result["success"] is False
        assert "openfoam.missing-project" in _codes(result)


@pytest.mark.e2e
@pytest.mark.skipif(
    not HANDOFF_GATE,
    reason=(
        "Set NUKE_E2E_FFN=1, NUKE_E2E_FFN_OPENMC_STATEPOINT, and "
        "NUKE_E2E_FFN_OPENMC_MODEL to convert a real OpenMC statepoint."
    ),
)
def test_openmc_handoff_preview_and_apply(tmp_path: Path) -> None:
    """Convert a real statepoint and write a patched project copy."""
    pytest.importorskip("openmc")
    pytest.importorskip("foamForNuclear")
    built = ffn_service.build_case(
        {
            "outputDirectory": str(tmp_path),
            "workingDirectory": str(tmp_path),
            "projectName": "guided",
            "templateId": "slab-1d-1g",
            "parameters": {},
        }
    )
    assert built["success"] is True, built.get("error")
    project = Path(built["projectFile"])
    original = project.read_text(encoding="utf-8")
    request = _handoff_request(project)

    preview = ffn_service.preview_openmc_nuclear_data(request)
    assert preview["success"] is True, preview.get("error")
    assert project.read_text(encoding="utf-8") == original
    assert preview["stateName"] == "openmc"
    assert preview["energyGroups"] == pytest.approx([0.0, 0.625, 20e6])
    assert preview["precGroups"] == [1, 2, 3, 4, 5, 6]
    assert [zone["zone"] for zone in preview["zones"]] == ["fuel", "cladding", "water"]
    assert "openfoam.openmc-tallies" not in _codes(preview)
    for zone in preview["zones"]:
        assert zone["energyGroups"] == 2
        assert zone["precGroups"] == 6
        for key in ("removalXS", "nuFissionXS", "diffusionCoefficient"):
            summary = zone[key]
            assert math.isfinite(summary["min"])
            assert math.isfinite(summary["max"])
            assert math.isfinite(summary["mean"])
            assert summary["min"] <= summary["mean"] <= summary["max"]

    applied = ffn_service.apply_openmc_nuclear_data(request)
    assert applied["success"] is True, applied.get("error")
    assert project.read_text(encoding="utf-8") == original
    patched = Path(applied["patchedProjectFile"])
    assert patched.name == "guided.openmc.nuke-openfoam"
    assert patched.is_file()
    assert applied["projectFile"] == str(project)
    assert applied["changedPaths"] == [str(patched)]
    payload = json.loads(patched.read_text(encoding="utf-8"))
    assert payload["version"] == "0.1.0"
    state = payload["state"]
    assert state["nuclearData"]["provenance"] == {
        "source": "openmc",
        "statepointPath": str(Path(STATEPOINT_PATH).resolve()),
        "modelDirectory": str(Path(MODEL_DIRECTORY).resolve()),
        "stateName": "openmc",
    }
    zones = state["nuclearData"]["zones"]
    assert [zone["name"] for zone in zones] == ["fuel", "cladding", "water"]
    for zone in zones:
        assert len(zone["removalXS"]) == 2
        assert len(zone["scatteringMatrixP0"]) == 2
        assert all(len(row) == 2 for row in zone["scatteringMatrixP0"])
        assert len(zone["decayConstant"]) == 6
        assert len(zone["delayedFraction"]) == 6
    assert ffn_service._validate_state(state) == []


@pytest.mark.e2e
def test_openmc_multizone_fixture_discovers_and_previews_zones(tmp_path: Path) -> None:
    """Build a real two-zone OpenMC model in tmp and map both zones end to end.

    Skips cleanly in the minimal profile: needs ``openmc`` and
    ``foamForNuclear`` importable (run under the full-profile interpreter,
    e.g. via ``NUKE_TEST_PYTHON``) and ``OPENMC_CROSS_SECTIONS`` pointing at
    a cross-section library containing H1.
    """
    openmc = pytest.importorskip("openmc", reason="e2e requires the full OpenMC profile")
    pytest.importorskip("foamForNuclear", reason="e2e requires foamForNuclear")
    cross_sections = os.environ.get("OPENMC_CROSS_SECTIONS")
    if not cross_sections or not Path(cross_sections).is_file():
        pytest.skip(
            "OPENMC_CROSS_SECTIONS not set — point it at a cross_sections.xml "
            "(see openmc.org data libraries)"
        )
    # The openmc executable must be discoverable for Model.run(): put the
    # running interpreter's bin directory first on PATH (sibling of python).
    bin_dir = str(Path(sys.executable).parent)
    if (Path(bin_dir) / "openmc").is_file() and bin_dir not in os.environ.get("PATH", "").split(
        os.pathsep
    ):
        os.environ["PATH"] = bin_dir + os.pathsep + os.environ.get("PATH", "")

    from foamForNuclear.openmcTools import MultiGroupXS, MultiGroupXSManager

    material_a = openmc.Material(name="mat-a")
    material_a.set_density("g/cm3", 1.0)
    material_a.add_nuclide("H1", 1.0)
    material_b = openmc.Material(name="mat-b")
    material_b.set_density("g/cm3", 0.05)
    material_b.add_nuclide("H1", 1.0)
    materials = openmc.Materials([material_a, material_b])

    box = openmc.model.RectangularPrism(10, 10, boundary_type="reflective")
    z_lo = openmc.ZPlane(z0=-5, boundary_type="reflective")
    z_hi = openmc.ZPlane(z0=5, boundary_type="reflective")
    y_plane = openmc.YPlane(y0=0)
    cell_a = openmc.Cell(name="cell-a", fill=material_a, region=-y_plane & -box & +z_lo & -z_hi)
    cell_b = openmc.Cell(name="cell-b", fill=material_b, region=+y_plane & -box & +z_lo & -z_hi)
    geometry = openmc.Geometry([cell_a, cell_b])

    settings = openmc.Settings()
    settings.run_mode = "fixed source"
    settings.particles = 500
    settings.batches = 5
    settings.source = openmc.IndependentSource(space=openmc.stats.Point((0.0, 0.0, 0.0)))

    energy_groups = openmc.mgxs.EnergyGroups([0, 0.625, 20e6])
    delayed_groups = [1, 2, 3, 4, 5, 6]
    manager = MultiGroupXSManager(geometry.root_universe, energy_groups, delayed_groups)
    for cell, zone in ((cell_a, "zone-a"), (cell_b, "zone-b")):
        manager.AddDomain(MultiGroupXS(cell, energy_groups, delayed_groups, genfoamName=zone))
    tallies = openmc.Tallies()
    manager.AddToTallies(tallies)

    model = openmc.Model(geometry=geometry, materials=materials, settings=settings, tallies=tallies)
    model_dir = tmp_path / "openmc-model"
    model_dir.mkdir()
    model.export_to_xml(str(model_dir))
    model.run(cwd=str(model_dir))
    statepoints = sorted(model_dir.glob("statepoint.*.h5"))
    assert statepoints, "OpenMC run produced no statepoint"
    statepoint = statepoints[-1]
    assert (model_dir / "model.xml").is_file()

    discovered = ffn_service.discover_openmc_domains(
        {"modelDirectory": str(model_dir), "statepointPath": str(statepoint)}
    )
    assert discovered["success"] is True, discovered.get("error")
    domain_names = {entry["domain"] for entry in discovered["domains"]}
    assert {"cell-a", "cell-b"} <= domain_names

    project = _write_project(tmp_path)
    preview = ffn_service.preview_openmc_nuclear_data(
        {
            "projectFile": str(project),
            "statepointPath": str(statepoint),
            "modelDirectory": str(model_dir),
            "energyGroups": [0, 0.625, 20e6],
            "delayedGroups": delayed_groups,
            "zones": [
                {"domain": "cell-a", "domainType": "cell", "zone": "zone-a", "fuelFraction": 1},
                {"domain": "cell-b", "domainType": "cell", "zone": "zone-b", "fuelFraction": 0},
            ],
        }
    )
    assert preview["success"] is True, preview.get("error")
    assert [zone["zone"] for zone in preview["zones"]] == ["zone-a", "zone-b"]
    ranges = {}
    for zone in preview["zones"]:
        assert zone["energyGroups"] == 2
        assert zone["precGroups"] == 6
        for key in ("removalXS", "nuFissionXS", "diffusionCoefficient"):
            summary = zone[key]
            assert math.isfinite(summary["min"])
            assert math.isfinite(summary["max"])
            assert math.isfinite(summary["mean"])
            assert summary["min"] <= summary["mean"] <= summary["max"]
        ranges[zone["zone"]] = zone["removalXS"]
    # Distinct zone densities map to distinct removal ranges per zone.
    assert ranges["zone-a"]["mean"] != pytest.approx(ranges["zone-b"]["mean"])


@pytest.mark.e2e
@pytest.mark.skipif(
    not HANDOFF_GATE,
    reason=(
        "Set NUKE_E2E_FFN=1, NUKE_E2E_FFN_OPENMC_STATEPOINT, and "
        "NUKE_E2E_FFN_OPENMC_MODEL to convert a real OpenMC statepoint."
    ),
)
def test_openmc_handoff_unknown_domain(tmp_path: Path) -> None:
    """A missing OpenMC domain reports the model finding and writes nothing."""
    pytest.importorskip("openmc")
    pytest.importorskip("foamForNuclear")
    built = ffn_service.build_case(
        {
            "outputDirectory": str(tmp_path),
            "workingDirectory": str(tmp_path),
            "projectName": "guided",
            "templateId": "slab-1d-1g",
            "parameters": {},
        }
    )
    assert built["success"] is True, built.get("error")
    project = Path(built["projectFile"])
    original = project.read_text(encoding="utf-8")
    request = _handoff_request(project)
    request["zones"][0]["domain"] = "Not a domain"
    result = ffn_service.preview_openmc_nuclear_data(request)
    assert result["success"] is False
    assert "openfoam.openmc-model" in _codes(result)
    assert project.read_text(encoding="utf-8") == original
    assert list(tmp_path.glob("*.openmc.nuke-openfoam")) == []
