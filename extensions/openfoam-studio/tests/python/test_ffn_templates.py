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
"""Template builder tests for the openfoam-studio bridge.

The fake API exercises request validation, parameter mapping, and output paths
without foamForNuclear. Real builds stay behind the NUKE_E2E_FFN gate.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

_SERVICE_DIR = Path(__file__).parent.parent.parent / "python"
sys.path.insert(0, str(_SERVICE_DIR))

import ffn_service  # noqa: E402

FFN_GATE = os.environ.get("NUKE_E2E_FFN") == "1"


def _codes(result: dict) -> list[str]:
    return [str(finding.get("code", "")) for finding in result.get("findings", [])]


class FakeNode:
    """Permissive stand-in for a foamForNuclear object hierarchy."""

    def __init__(self) -> None:
        object.__setattr__(self, "_items", [])
        object.__setattr__(self, "_values", {})

    def __getattr__(self, name: str):
        if name in ("_items", "_values"):
            raise AttributeError(name)
        if name == "append":
            return self._items.append
        if name == "extend":
            return self._items.extend
        node = FakeNode()
        self._values[name] = node
        return node

    def __setattr__(self, name: str, value) -> None:
        if name in ("_items", "_values"):
            object.__setattr__(self, name, value)
        else:
            self._values[name] = value

    def __getitem__(self, key):
        node = FakeNode()
        self._values[key] = node
        return node

    def __setitem__(self, key, value) -> None:
        self._values[key] = value

    def __call__(self, *args, **kwargs):
        return FakeNode()


class FakeCase:
    """Fake foamForNuclear case that writes the minimum exported layout."""

    def __init__(self, caseFolder: str = ".", **kwargs) -> None:
        self.caseFolder = caseFolder
        self.settings = FakeNode()
        self.solvers = FakeNode()
        self.timeFolders = kwargs.get("timeFolders") or []

    def export_to_openfoam(self) -> None:
        target = Path(self.caseFolder)
        (target / "system").mkdir(parents=True, exist_ok=True)
        (target / "0").mkdir(parents=True, exist_ok=True)
        (target / "system" / "controlDict").write_text("application offbeat;\n", encoding="utf-8")
        (target / "0" / "T").write_text("internalField uniform 300;\n", encoding="utf-8")


class FakeOffbeatCase(FakeCase):
    """Fake OffbeatCase with a solver aggregate."""

    def __init__(self, mesh=None, caseFolder: str = ".", **kwargs) -> None:
        super().__init__(caseFolder=caseFolder, **kwargs)
        self.solver = FakeNode()
        self.stressAnalysis = FakeNode()


class FakeModule:
    """Fake foamForNuclear package."""

    Case = FakeCase
    OffbeatCase = FakeOffbeatCase

    def __init__(self) -> None:
        self.calls: list[tuple[str, tuple, dict]] = []

    def __getattr__(self, name: str):
        node = FakeNode()
        return node


def _fake_ffn() -> FakeModule:
    return FakeModule()


def _build_request(tmp_path: Path, template_id: str, parameters: dict | None = None) -> dict:
    return {
        "outputDirectory": str(tmp_path),
        "workingDirectory": str(tmp_path),
        "projectName": template_id.replace(".", "-"),
        "templateId": template_id,
        "parameters": parameters or {},
    }


def test_catalog_marks_buildable_templates_and_parameter_schemas() -> None:
    """The catalog exposes buildable flags and only fixed parameter surfaces."""
    templates = {template["id"]: template for template in ffn_service.list_tutorials()["templates"]}
    assert templates["slab-1d-1g"]["buildable"] is True
    assert templates["2d-fftf"]["buildable"] is True
    assert templates["generic-pwr"]["buildable"] is True
    assert templates["3d-small-esfr"]["buildable"] is True
    assert templates["3d-small-esfr"]["parameters"]
    assert templates["msr"]["buildable"] is True
    assert templates["msr"]["parameters"]
    assert templates["htgr"]["buildable"] is True
    assert templates["htgr"]["parameters"]
    assert templates["sfr"]["buildable"] is False
    assert templates["sfr"]["limitations"]

    fftf_keys = {parameter["key"] for parameter in templates["2d-fftf"]["parameters"]}
    assert fftf_keys == {
        "power",
        "inletTemperature",
        "massFlowRate",
        "transient",
        "endTime",
        "deltaT",
        "processes",
    }
    pwr_keys = {parameter["key"] for parameter in templates["generic-pwr"]["parameters"]}
    assert pwr_keys == {
        "fuelMaterial",
        "claddingMaterial",
        "powerHistory",
        "burnupModel",
        "linearHeatRate",
        "initialTemperature",
        "endTime",
        "axialSlices",
        "processes",
    }
    esfr_keys = {parameter["key"] for parameter in templates["3d-small-esfr"]["parameters"]}
    assert esfr_keys == {
        "power",
        "inletTemperature",
        "massFlowRate",
        "transient",
        "endTime",
        "deltaT",
        "processes",
    }
    defaults = {p["key"]: p["defaultValue"] for p in templates["3d-small-esfr"]["parameters"]}
    assert defaults["power"] == pytest.approx(8.0e8)
    assert defaults["inletTemperature"] == pytest.approx(668.0)
    assert templates["2d-fftf"]["parameterSummary"]
    assert templates["generic-pwr"]["parameterSummary"]
    assert templates["3d-small-esfr"]["parameterSummary"]
    msr_keys = {parameter["key"] for parameter in templates["msr"]["parameters"]}
    assert msr_keys == {
        "power",
        "inletTemperature",
        "hxTemperature",
        "massFlowRate",
        "transient",
        "endTime",
        "deltaT",
        "processes",
    }
    msr_defaults = {p["key"]: p["defaultValue"] for p in templates["msr"]["parameters"]}
    assert msr_defaults["power"] == pytest.approx(2.0e7)
    assert msr_defaults["inletTemperature"] == pytest.approx(900.0)
    assert msr_defaults["hxTemperature"] == pytest.approx(900.0)
    assert msr_defaults["massFlowRate"] == pytest.approx(1250.0)
    assert templates["msr"]["parameterSummary"]
    htgr_keys = {parameter["key"] for parameter in templates["htgr"]["parameters"]}
    assert htgr_keys == {
        "power",
        "inletTemperature",
        "massFlowRate",
        "transient",
        "endTime",
        "deltaT",
        "processes",
    }
    htgr_defaults = {p["key"]: p["defaultValue"] for p in templates["htgr"]["parameters"]}
    assert htgr_defaults["power"] == pytest.approx(1.0e7)
    assert htgr_defaults["inletTemperature"] == pytest.approx(523.15)
    assert htgr_defaults["massFlowRate"] == pytest.approx(4.28)
    assert templates["htgr"]["parameterSummary"]


def test_unknown_and_out_of_range_parameters_fail_before_dependencies(tmp_path: Path) -> None:
    """Only the declared parameter keys and ranges are accepted."""
    request = _build_request(tmp_path, "2d-fftf", {"power": 0})
    result = ffn_service.build_case(request)
    assert result["success"] is False
    assert "openfoam.invalid-parameters" in _codes(result)

    request = _build_request(tmp_path, "2d-fftf", {"rawDictionary": "system/fvSchemes"})
    result = ffn_service.build_case(request)
    assert result["success"] is False
    assert "openfoam.unknown-parameter" in _codes(result)

    request = _build_request(tmp_path, "generic-pwr", {"fuelMaterial": "Thorium"})
    result = ffn_service.build_case(request)
    assert result["success"] is False
    assert "openfoam.invalid-parameters" in _codes(result)

    request = _build_request(tmp_path, "generic-pwr", {"axialSlices": 2})
    result = ffn_service.build_case(request)
    assert result["success"] is False
    assert "openfoam.invalid-parameters" in _codes(result)

    request = _build_request(tmp_path, "3d-small-esfr", {"power": 1.0})
    result = ffn_service.build_case(request)
    assert result["success"] is False
    assert "openfoam.invalid-parameters" in _codes(result)

    request = _build_request(tmp_path, "3d-small-esfr", {"geometry": "full-3d"})
    result = ffn_service.build_case(request)
    assert result["success"] is False
    assert "openfoam.unknown-parameter" in _codes(result)

    request = _build_request(tmp_path, "3d-small-esfr", {"inletTemperature": 100})
    result = ffn_service.build_case(request)
    assert result["success"] is False
    assert "openfoam.invalid-parameters" in _codes(result)

    request = _build_request(tmp_path, "msr", {"power": 1.0})
    result = ffn_service.build_case(request)
    assert result["success"] is False
    assert "openfoam.invalid-parameters" in _codes(result)

    request = _build_request(tmp_path, "msr", {"hxTemperature": 100})
    result = ffn_service.build_case(request)
    assert result["success"] is False
    assert "openfoam.invalid-parameters" in _codes(result)

    request = _build_request(tmp_path, "msr", {"geometry": "closed-loop"})
    result = ffn_service.build_case(request)
    assert result["success"] is False
    assert "openfoam.unknown-parameter" in _codes(result)

    request = _build_request(tmp_path, "htgr", {"power": 1.0})
    result = ffn_service.build_case(request)
    assert result["success"] is False
    assert "openfoam.invalid-parameters" in _codes(result)

    request = _build_request(tmp_path, "htgr", {"massFlowRate": 0})
    result = ffn_service.build_case(request)
    assert result["success"] is False
    assert "openfoam.invalid-parameters" in _codes(result)

    request = _build_request(tmp_path, "htgr", {"geometry": "full-pebble"})
    result = ffn_service.build_case(request)
    assert result["success"] is False
    assert "openfoam.unknown-parameter" in _codes(result)


def test_template_process_cap_fails_before_dependencies(tmp_path: Path) -> None:
    """FFTF, SmallESFR, MSFR, HTGR, and generic-PWR builds reject more than 64 processes up front."""
    for template_id in ("2d-fftf", "3d-small-esfr", "msr", "htgr", "generic-pwr"):
        request = _build_request(tmp_path, template_id, {"processes": 65})
        result = ffn_service.build_case(request)
        assert result["success"] is False
        assert "openfoam.invalid-parameters" in _codes(result), result


def test_reference_only_template_is_rejected(tmp_path: Path) -> None:
    """Reference cards stay unbuildable."""
    request = _build_request(tmp_path, "sfr")
    result = ffn_service.build_case(request)
    assert result["success"] is False
    assert "openfoam.unsupported-template" in _codes(result)


def test_fftf_state_maps_parameters_and_mesh() -> None:
    """The FFTF state carries the fixed wedge region map and run settings."""
    state = ffn_service.fftf_state(
        {
            "power": 1.5e8,
            "inletTemperature": 700,
            "massFlowRate": 3000,
            "transient": True,
            "endTime": 50,
            "deltaT": 0.5,
            "processes": 4,
        }
    )
    assert state["templateId"] == "2d-fftf"
    assert state["metadata"]["templateParameters"]["power"] == pytest.approx(1.5e8)
    assert state["mesh"]["geometry"] == "2d-fftf-wedge"
    assert [zone["name"] for zone in state["mesh"]["radialZones"]] == [
        "DRI_IFU",
        "DRI_OFU",
        "DRI_CR",
        "DRI_GPL",
        "DRI_GEM",
    ]
    assert state["run"]["transient"] is True
    assert state["run"]["processes"] == 4
    assert ffn_service._validate_state(state) == []


def test_small_esfr_state_maps_parameters_and_zones() -> None:
    """The SmallESFR state carries the reduced sector map and tutorial XS values."""
    state = ffn_service.small_esfr_state(
        {
            "power": 9.0e8,
            "inletTemperature": 700,
            "massFlowRate": 10000,
            "transient": True,
            "endTime": 50,
            "deltaT": 0.5,
            "processes": 4,
        }
    )
    assert state["templateId"] == "3d-small-esfr"
    assert state["solver"] == "GeN-Foam"
    assert state["metadata"]["templateParameters"]["power"] == pytest.approx(9.0e8)
    assert state["metadata"]["templateParameters"]["inletTemperature"] == pytest.approx(700)
    assert state["mesh"]["geometry"] == "3d-small-esfr-sector"
    assert [zone["name"] for zone in state["mesh"]["radialZones"]] == [
        "innerCore",
        "outerCore",
        "radialReflector",
        "follower",
        "upperReflector",
    ]
    zones = {zone["name"]: zone for zone in state["nuclearData"]["zones"]}
    assert zones["innerCore"]["fuelFraction"] == pytest.approx(0.46)
    assert zones["innerCore"]["removalXS"] == pytest.approx([0.6262])
    assert zones["innerCore"]["nuFissionXS"] == pytest.approx([0.710612])
    assert zones["outerCore"]["removalXS"] == pytest.approx([0.6444])
    assert zones["radialReflector"]["nuFissionXS"] == pytest.approx([0.0])
    assert len(zones["innerCore"]["decayConstant"]) == 8
    assert len(zones["innerCore"]["delayedFraction"]) == 8
    assert state["run"]["transient"] is True
    assert state["run"]["processes"] == 4
    assert ffn_service._validate_state(state) == []

    defaults = ffn_service.small_esfr_state()
    params = defaults["metadata"]["templateParameters"]
    assert params["power"] == pytest.approx(8.0e8)
    assert params["inletTemperature"] == pytest.approx(668.0)
    assert params["transient"] is False
    assert defaults["run"]["endTime"] == pytest.approx(1.0)


def test_msfr_state_maps_parameters_and_bands() -> None:
    """The MSFR state carries the reduced wedge band map and tutorial XS values."""
    state = ffn_service.msfr_state(
        {
            "power": 3.0e7,
            "inletTemperature": 950,
            "hxTemperature": 850,
            "massFlowRate": 2000,
            "transient": True,
            "endTime": 50,
            "deltaT": 0.5,
            "processes": 4,
        }
    )
    assert state["templateId"] == "msr"
    assert state["solver"] == "GeN-Foam"
    params = state["metadata"]["templateParameters"]
    assert params["power"] == pytest.approx(3.0e7)
    assert params["inletTemperature"] == pytest.approx(950)
    assert params["hxTemperature"] == pytest.approx(850)
    assert params["massFlowRate"] == pytest.approx(2000)
    assert state["mesh"]["geometry"] == "2d-msfr-wedge"
    assert [zone["name"] for zone in state["mesh"]["radialZones"]] == [
        "main_fd",
        "intermed",
        "hx",
        "pump",
    ]
    zones = {zone["name"]: zone for zone in state["nuclearData"]["zones"]}
    assert set(zones) == {"main_fd", "intermed", "hx", "pump"}
    core = zones["main_fd"]
    assert core["fuelFraction"] == pytest.approx(1.0)
    assert len(core["removalXS"]) == 6
    assert core["removalXS"] == pytest.approx([6.8997, 3.9555, 1.7741, 1.9834, 1.6377, 3.5663])
    assert core["nuFissionXS"][0] == pytest.approx(0.575548)
    assert len(core["scatteringMatrixP0"]) == 6
    assert all(len(row) == 6 for row in core["scatteringMatrixP0"])
    assert len(core["decayConstant"]) == 8
    assert len(core["delayedFraction"]) == 8
    # Every loop zone carries the same fissile reference state.
    assert zones["hx"]["removalXS"] == pytest.approx(core["removalXS"])
    assert zones["pump"]["nuFissionXS"] == pytest.approx(core["nuFissionXS"])
    assert state["run"]["transient"] is True
    assert state["run"]["processes"] == 4
    assert ffn_service._validate_state(state) == []

    defaults = ffn_service.msfr_state()
    default_params = defaults["metadata"]["templateParameters"]
    assert default_params["power"] == pytest.approx(2.0e7)
    assert default_params["inletTemperature"] == pytest.approx(900.0)
    assert default_params["hxTemperature"] == pytest.approx(900.0)
    assert default_params["transient"] is False
    assert defaults["run"]["endTime"] == pytest.approx(1.0)


def test_htgr_state_maps_parameters_and_bands() -> None:
    """The HTGR state carries the reduced pebble-bed sector map and representative XS values."""
    state = ffn_service.htgr_state(
        {
            "power": 2.0e7,
            "inletTemperature": 600,
            "massFlowRate": 8.0,
            "transient": True,
            "endTime": 50,
            "deltaT": 0.5,
            "processes": 4,
        }
    )
    assert state["templateId"] == "htgr"
    assert state["solver"] == "GeN-Foam"
    params = state["metadata"]["templateParameters"]
    assert params["power"] == pytest.approx(2.0e7)
    assert params["inletTemperature"] == pytest.approx(600)
    assert params["massFlowRate"] == pytest.approx(8.0)
    assert state["mesh"]["geometry"] == "3d-htr10-sector"
    assert state["mesh"]["length"] == pytest.approx(2.9)
    assert [zone["name"] for zone in state["mesh"]["radialZones"]] == ["core", "reflector"]
    zones = {zone["name"]: zone for zone in state["nuclearData"]["zones"]}
    assert zones["core"]["removalXS"] == pytest.approx([0.5])
    assert zones["core"]["nuFissionXS"] == pytest.approx([0.5])
    assert zones["reflector"]["nuFissionXS"] == pytest.approx([0.0])
    assert state["run"]["transient"] is True
    assert state["run"]["processes"] == 4
    assert ffn_service._validate_state(state) == []

    defaults = ffn_service.htgr_state()
    default_params = defaults["metadata"]["templateParameters"]
    assert default_params["power"] == pytest.approx(1.0e7)
    assert default_params["inletTemperature"] == pytest.approx(523.15)
    assert default_params["transient"] is False
    assert defaults["run"]["endTime"] == pytest.approx(1.0)


def test_generic_pwr_state_maps_materials_and_axial_slices() -> None:
    """The fuel state carries material cards, power history, and axial slices."""
    state = ffn_service.generic_pwr_state(
        {
            "fuelMaterial": "MOX",
            "claddingMaterial": "SiC",
            "powerHistory": "constant",
            "burnupModel": "fbr",
            "linearHeatRate": 15,
            "endTime": 1200,
            "axialSlices": 40,
            "processes": 2,
        }
    )
    assert state["solver"] == "OFFBEAT"
    assert state["templateId"] == "generic-pwr"
    params = state["metadata"]["templateParameters"]
    assert params["fuelMaterial"] == "MOX"
    assert params["claddingMaterial"] == "SiC"
    assert params["axialSlices"] == 40
    assert state["mesh"]["axialSlices"] == 40
    assert state["run"]["processes"] == 2
    assert ffn_service._validate_state(state) == []


def test_fake_ffn_builds_fftf_without_ffn(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A fake API build writes the project and case without foamForNuclear."""
    fake = _fake_ffn()
    monkeypatch.setattr(ffn_service, "HAS_FFN", True)
    monkeypatch.setattr(ffn_service, "_import_ffn", lambda: fake)
    request = _build_request(
        tmp_path,
        "2d-fftf",
        {"power": 2.5e8, "inletTemperature": 650, "processes": 1},
    )
    result = ffn_service.build_case(request)
    assert result["success"] is True, result.get("error")
    case_directory = Path(result["caseDirectory"])
    assert (case_directory / "system" / "controlDict").is_file()
    assert (case_directory / "0").is_dir()
    assert Path(result["projectFile"]).is_file()
    assert result["state"]["templateId"] == "2d-fftf"
    assert result["state"]["metadata"]["templateParameters"]["power"] == pytest.approx(2.5e8)


def test_fake_ffn_builds_small_esfr_without_ffn(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A fake API build writes the SmallESFR project and case without foamForNuclear."""
    fake = _fake_ffn()
    monkeypatch.setattr(ffn_service, "HAS_FFN", True)
    monkeypatch.setattr(ffn_service, "_import_ffn", lambda: fake)
    request = _build_request(
        tmp_path,
        "3d-small-esfr",
        {"power": 8.0e8, "inletTemperature": 668, "processes": 1},
    )
    result = ffn_service.build_case(request)
    assert result["success"] is True, result.get("error")
    case_directory = Path(result["caseDirectory"])
    assert (case_directory / "system" / "controlDict").is_file()
    assert (case_directory / "0").is_dir()
    assert Path(result["projectFile"]).is_file()
    assert result["state"]["templateId"] == "3d-small-esfr"
    assert result["state"]["metadata"]["templateParameters"]["power"] == pytest.approx(8.0e8)


def test_fake_ffn_builds_msfr_without_ffn(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A fake API build writes the MSFR project and case without foamForNuclear."""
    fake = _fake_ffn()
    monkeypatch.setattr(ffn_service, "HAS_FFN", True)
    monkeypatch.setattr(ffn_service, "_import_ffn", lambda: fake)
    request = _build_request(
        tmp_path,
        "msr",
        {"power": 2.0e7, "inletTemperature": 900, "hxTemperature": 900, "processes": 1},
    )
    result = ffn_service.build_case(request)
    assert result["success"] is True, result.get("error")
    case_directory = Path(result["caseDirectory"])
    assert (case_directory / "system" / "controlDict").is_file()
    assert (case_directory / "0").is_dir()
    assert Path(result["projectFile"]).is_file()
    assert result["state"]["templateId"] == "msr"
    assert result["state"]["metadata"]["templateParameters"]["power"] == pytest.approx(2.0e7)
    assert result["state"]["metadata"]["templateParameters"]["hxTemperature"] == pytest.approx(
        900.0
    )


def test_fake_ffn_builds_htgr_without_ffn(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A fake API build writes the HTGR project and case without foamForNuclear."""
    fake = _fake_ffn()
    monkeypatch.setattr(ffn_service, "HAS_FFN", True)
    monkeypatch.setattr(ffn_service, "_import_ffn", lambda: fake)
    request = _build_request(
        tmp_path,
        "htgr",
        {"power": 1.0e7, "inletTemperature": 523.15, "processes": 1},
    )
    result = ffn_service.build_case(request)
    assert result["success"] is True, result.get("error")
    case_directory = Path(result["caseDirectory"])
    assert (case_directory / "system" / "controlDict").is_file()
    assert (case_directory / "0").is_dir()
    assert Path(result["projectFile"]).is_file()
    assert result["state"]["templateId"] == "htgr"
    assert result["state"]["metadata"]["templateParameters"]["power"] == pytest.approx(1.0e7)
    assert result["state"]["metadata"]["templateParameters"]["inletTemperature"] == pytest.approx(
        523.15
    )


def test_fake_ffn_builds_generic_pwr_without_offbeat(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A fake API build writes the PWR project and case."""
    fake = _fake_ffn()
    monkeypatch.setattr(ffn_service, "HAS_FFN", True)
    monkeypatch.setattr(ffn_service, "_import_ffn", lambda: fake)
    request = _build_request(
        tmp_path,
        "generic-pwr",
        {"fuelMaterial": "MOX", "claddingMaterial": "SiC", "axialSlices": 12},
    )
    result = ffn_service.build_case(request)
    assert result["success"] is True, result.get("error")
    case_directory = Path(result["caseDirectory"])
    assert (case_directory / "system" / "controlDict").is_file()
    assert Path(result["projectFile"]).is_file()
    assert result["state"]["solver"] == "OFFBEAT"


def test_ffn_api_surface_matches_builder_expectations() -> None:
    """Catch descriptor drift in the pinned FFN API without requiring a solver."""
    ffn = pytest.importorskip("foamForNuclear")
    sodium = ffn.thermo.SodiumConst(
        pRef=1.0e5,
        molWeight=22.989769,
        rho=1000.0,
        Cp=850.0,
        Hf=0.0,
        Sf=0.0,
        mu=1.8e-4,
        kappa=65.0,
        Pr=5.6664993e-3,
    )
    assert sodium.rho == pytest.approx(1000.0)

    salt = ffn.thermo.SodiumBoussinesq(
        pRef=1.0e5,
        molWeight=33.4266,
        rho0=4125.0,
        T0=900.0,
        beta=2.0e-4,
        Cp=1600.0,
        Hf=0.0,
        mu=0.01,
        Pr=8.0,
    )
    assert salt.rho0 == pytest.approx(4125.0)
    assert salt.Cp == pytest.approx(1600.0)

    settings = ffn.OffbeatCase(caseFolder="api-surface-check").settings
    for name in (
        "userTime",
        "adjustableTimeStep",
        "maxDeltaT",
        "minDeltaT",
        "maxRelativeDeltaTIncrease",
        "minRelativeDeltaTDecrease",
        "maxRelativePowerIncrease",
        "maxRelativePowerDecrease",
        "maxBurnupIncrease",
        "maxAverageCreep",
        "maxMaximumCreep",
    ):
        assert hasattr(settings, name), f"ControlDictOffbeat lost {name}"
    assert hasattr(ffn.mesh, "rod_2d_rz")
    assert hasattr(ffn.offbeat_lib.heat_source, "TimeDependentLhgr")


@pytest.mark.e2e
@pytest.mark.skipif(not FFN_GATE, reason="Set NUKE_E2E_FFN=1 to build real templates.")
def test_build_fftf_real_environment(tmp_path: Path) -> None:
    """Build the FFTF template with the real foamForNuclear API."""
    pytest.importorskip("foamForNuclear")
    status = ffn_service.check_environment({})
    if not status.get("ffnAvailable"):
        pytest.skip("foamForNuclear is not available in this environment.")
    result = ffn_service.build_case(_build_request(tmp_path, "2d-fftf"))
    assert result["success"] is True, result.get("error")
    case_directory = Path(result["caseDirectory"])
    assert (case_directory / "system" / "controlDict").is_file()
    assert (case_directory / "system" / "neutroRegion" / "blockMeshDict").is_file()
    assert (case_directory / "system" / "fluidRegion" / "blockMeshDict").is_file()


@pytest.mark.e2e
@pytest.mark.skipif(not FFN_GATE, reason="Set NUKE_E2E_FFN=1 to build real templates.")
def test_build_small_esfr_real_environment(tmp_path: Path) -> None:
    """Build the SmallESFR template with the real foamForNuclear API."""
    pytest.importorskip("foamForNuclear")
    status = ffn_service.check_environment({})
    if not status.get("ffnAvailable"):
        pytest.skip("foamForNuclear is not available in this environment.")
    result = ffn_service.build_case(_build_request(tmp_path, "3d-small-esfr"))
    assert result["success"] is True, result.get("error")
    case_directory = Path(result["caseDirectory"])
    assert (case_directory / "system" / "controlDict").is_file()
    assert (case_directory / "system" / "neutroRegion" / "blockMeshDict").is_file()
    assert (case_directory / "system" / "fluidRegion" / "blockMeshDict").is_file()


@pytest.mark.e2e
@pytest.mark.skipif(not FFN_GATE, reason="Set NUKE_E2E_FFN=1 to build real templates.")
def test_build_msfr_real_environment(tmp_path: Path) -> None:
    """Build the MSFR template with the real foamForNuclear API."""
    pytest.importorskip("foamForNuclear")
    status = ffn_service.check_environment({})
    if not status.get("ffnAvailable"):
        pytest.skip("foamForNuclear is not available in this environment.")
    result = ffn_service.build_case(_build_request(tmp_path, "msr"))
    assert result["success"] is True, result.get("error")
    case_directory = Path(result["caseDirectory"])
    assert (case_directory / "system" / "controlDict").is_file()
    assert (case_directory / "system" / "neutroRegion" / "blockMeshDict").is_file()
    assert (case_directory / "system" / "fluidRegion" / "blockMeshDict").is_file()


@pytest.mark.e2e
@pytest.mark.skipif(not FFN_GATE, reason="Set NUKE_E2E_FFN=1 to build real templates.")
def test_build_htgr_real_environment(tmp_path: Path) -> None:
    """Build the HTGR template with the real foamForNuclear API."""
    pytest.importorskip("foamForNuclear")
    status = ffn_service.check_environment({})
    if not status.get("ffnAvailable"):
        pytest.skip("foamForNuclear is not available in this environment.")
    result = ffn_service.build_case(_build_request(tmp_path, "htgr"))
    assert result["success"] is True, result.get("error")
    case_directory = Path(result["caseDirectory"])
    assert (case_directory / "system" / "controlDict").is_file()
    assert (case_directory / "system" / "neutroRegion" / "blockMeshDict").is_file()
    assert (case_directory / "system" / "fluidRegion" / "blockMeshDict").is_file()
    phase = (case_directory / "constant" / "fluidRegion" / "phaseProperties").read_text(
        encoding="utf-8"
    )
    assert "nuclearSteadyStatePebble" in phase
    assert (case_directory / "0" / "fluidRegion" / "powerDensityStructure").is_file()


@pytest.mark.e2e
@pytest.mark.skipif(not FFN_GATE, reason="Set NUKE_E2E_FFN=1 to build real templates.")
def test_build_generic_pwr_real_environment(tmp_path: Path) -> None:
    """Build the PWR template with the real OFFBEAT API."""
    pytest.importorskip("foamForNuclear")
    status = ffn_service.check_environment({})
    if not status.get("ffnAvailable"):
        pytest.skip("foamForNuclear is not available in this environment.")
    result = ffn_service.build_case(_build_request(tmp_path, "generic-pwr"))
    assert result["success"] is True, result.get("error")
    case_directory = Path(result["caseDirectory"])
    assert (case_directory / "system" / "controlDict").is_file()
    assert (case_directory / "system" / "blockMeshDict").is_file()


@pytest.mark.e2e
@pytest.mark.skipif(not FFN_GATE, reason="Set NUKE_E2E_FFN=1 to run real FFN templates.")
@pytest.mark.parametrize(
    ("template", "parameters", "time_dir", "fields"),
    [
        ("2d-fftf", {}, "1", ("fluidRegion/T", "fluidRegion/U", "neutroRegion/powerDensity")),
        (
            "2d-fftf",
            {"transient": True, "endTime": 0.1, "deltaT": 0.05},
            "0.1",
            ("fluidRegion/T", "fluidRegion/U", "neutroRegion/powerDensity"),
        ),
        ("generic-pwr", {"endTime": 1, "axialSlices": 4}, "1", ("T", "D")),
    ],
)
def test_run_reactor_and_fuel_templates(
    tmp_path: Path, template: str, parameters: dict, time_dir: str, fields: tuple[str, ...]
) -> None:
    """Run the generated case and verify the solver writes its expected fields."""
    status = ffn_service.check_environment({})
    offbeat = template == "generic-pwr"
    readiness = "offbeatReady" if offbeat else "ready"
    assert status[readiness], status["findings"]
    built = ffn_service.build_case(_build_request(tmp_path, template, parameters))
    assert built["success"], built.get("error")
    result = ffn_service.run_case({"projectFile": built["projectFile"]})
    assert result["success"], result.get("error")
    case = Path(built["caseDirectory"])
    assert result["logFile"] in result["artifacts"]
    assert all((case / time_dir / field).stat().st_size > 0 for field in fields)
    field_request = {"caseDirectory": str(case), "templateId": template}
    inventory = ffn_service.list_run_fields(field_request)
    assert inventory["success"], inventory["findings"]
    assert {step["id"] for region in inventory["regions"] for step in region["times"]} == (
        {"0.05", "0.1"} if parameters.get("transient") else {time_dir}
    )
    summary = ffn_service.summarize_results({"caseDirectory": str(case)})
    assert summary["residuals"] == result["residuals"]
    if offbeat:
        assert "openfoam.missing-keff" not in _codes(result)
        assert "openfoam.missing-keff" not in _codes(summary)
        assert 0 < result["fissionGasReleasePercent"] < 100
        assert summary["fissionGasReleasePercent"] == result["fissionGasReleasePercent"]
    else:
        assert result["keff"] > 0
        assert summary["keff"] == result["keff"]
        if parameters.get("transient"):
            assert any(
                float(line.split()[-2]) > 0
                for line in result["logTail"].splitlines()
                if line.startswith("Total power in nuclearFuelPin = ")
            )
            pyvista = pytest.importorskip("pyvista")
            artifact = case.parent / "coolant-temperature.vtp"
            exported = ffn_service.export_run_temperature(
                {"caseDirectory": str(case), "artifact": str(artifact)}
            )
            assert exported["success"], exported["findings"]
            assert exported["time"] == pytest.approx(0.1)
            grid = pyvista.read(artifact)
            assert grid.n_cells > 0
            assert grid.is_all_triangles
            assert grid.cell_data["T"].min() > 600
    pytest.importorskip("pyvista")
    measured = ffn_service.summarize_run_model(
        {**field_request, "wedgeAngle": 10, "fullCorePower": 2e8}
    )
    assert measured["success"], measured["findings"]
    assert measured["time"] == {"id": time_dir, "unit": "h" if offbeat else "s"}
    metrics = measured["metrics"]
    if offbeat:
        assert 800 < metrics["peakFuelTemperature"] < 1000
        assert 0 < metrics["peakRodDisplacement"] < 0.01
    else:
        assert metrics["coolantInletTemperature"] == pytest.approx(633.15, abs=0.001)
        assert metrics["coolantTemperatureRise"] == pytest.approx(
            metrics["coolantOutletTemperature"] - metrics["coolantInletTemperature"]
        )
        assert metrics["wedgeTargetPower"] == pytest.approx(2e8 / 36)
        if parameters.get("transient"):
            assert 0 < metrics["wedgeFuelPinPower"] < metrics["wedgeTargetPower"]
    if offbeat or parameters.get("transient"):
        pyvista = pytest.importorskip("pyvista")
        for relative_field in fields:
            region, _, name = relative_field.rpartition("/")
            earlier_time = "0.05" if parameters.get("transient") else time_dir
            selection = {
                **field_request,
                "region": region or "default",
                "timeId": earlier_time,
                "name": name,
            }
            result = ffn_service.export_run_field(selection)
            assert result["success"], result["findings"]
            assert result == ffn_service.export_run_field(selection)
            volume = pyvista.read(result["artifact"])
            assert isinstance(volume, pyvista.UnstructuredGrid)
            assert volume.n_cells > 0
            values = volume.cell_data[name]
            assert values.shape == (
                (volume.n_cells, 3) if name in ("U", "D") else (volume.n_cells,)
            )
            definition = next(
                field
                for item in inventory["regions"]
                if item["id"] == selection["region"]
                for step in item["times"]
                if step["id"] == earlier_time
                for field in step["fields"]
                if field["name"] == name
            )
            frame = ffn_service.export_run_frame(
                {
                    **selection,
                    "regions": [selection["region"]],
                    "components": definition["components"],
                    "dimensions": definition["dimensions"],
                }
            )
            assert frame["success"], frame["findings"]
            assert frame["orderedMeshId"]
            frame_values = pyvista.read(frame["artifact"]).cell_data[name]
            assert frame_values.dtype.itemsize == 8
            # The single-field legacy export rounds to six significant digits.
            assert frame_values == pytest.approx(values, rel=6e-6)
            sampled = ffn_service.dispatch(
                {
                    **field_request,
                    "operation": "sampleRun",
                    "mode": "history",
                    "runId": "template-attempt",
                    "sample": {
                        "kind": "point",
                        "label": "First cell center",
                        "region": selection["region"],
                        "units": "m",
                        "field": definition,
                        "position": volume.cell_centers().points[0].tolist(),
                    },
                }
            )
            assert sampled["success"], sampled["findings"]
            assert sampled["timeUnit"] == ("h" if offbeat else "s")
            first = sampled["rows"][0]
            assert first["timeId"] == earlier_time
            assert first["status"] == "sampled"
            expected = [float(values[0])] if definition["components"] == 1 else values[0].tolist()
            # The reference volume uses the legacy VTK ASCII writer's decimal precision.
            assert first["values"] == pytest.approx(expected, rel=5e-6)
