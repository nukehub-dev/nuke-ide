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
"""Thermal benchmark builder, measurement, and committed-fixture contract."""

from __future__ import annotations

import json
import os
import shutil
from pathlib import Path

import pytest
from openfoam_thermal_benchmark import (
    INTERFACE_PAIR_ID,
    THERMAL_BENCHMARK_SPEC,
    _generic_patch_role,
    _heat_rows_at,
    _property_constants,
    _reference_values,
    _scalar_at,
    benchmark_spec,
    build_thermal_benchmark_case,
    measure_heat_budget,
    measure_thermal_benchmark,
)

FIXTURE = (
    Path(__file__).resolve().parents[1]
    / "fixtures"
    / "thermal-conduction"
    / "two-layer-steady.json"
)


def test_reference_values_are_the_hand_calculated_targets():
    reference = _reference_values(benchmark_spec())
    assert reference["layerResistanceA"] == pytest.approx(0.005)
    assert reference["layerResistanceB"] == pytest.approx(0.04)
    assert reference["totalResistance"] == pytest.approx(0.045)
    assert reference["fluxDensity"] == pytest.approx(2222.222222222222)
    assert reference["interfaceTemperature"] == pytest.approx(388.8888888888889)
    assert reference["heatRate"] == pytest.approx(22.22222222222222)


def test_reference_rejects_a_nonpositive_driving_difference():
    with pytest.raises(ValueError, match="must exceed"):
        benchmark_spec({"thermalBenchmark": {"hotTemperature": 300, "coldTemperature": 300}})
    with pytest.raises(ValueError, match="must exceed"):
        benchmark_spec({"thermalBenchmark": {"hotTemperature": 299, "coldTemperature": 300}})


def test_committed_fixture_matches_the_frozen_reference_and_tolerance():
    fixture = json.loads(FIXTURE.read_text(encoding="utf-8"))
    assert fixture["fixture"]["solver"] == "chtMultiRegionFoam"
    assert fixture["fixture"]["openfoamVersion"] == "v2606"
    assert fixture["fixture"]["time"]["evaluationWrite"] == "800"
    assert fixture["verdict"] == "passed"
    reference = fixture["reference"]
    assert reference["fluxDensity"] == pytest.approx(2222.222222222222)
    assert reference["interfaceTemperature"] == pytest.approx(388.8888888888889)
    observed = fixture["observed"]
    tolerance = fixture["tolerances"]
    assert (
        abs(observed["interfaceTemperature"] - reference["interfaceTemperature"])
        <= tolerance["interfaceTemperature"]["absolute"]
    )
    assert abs(observed["heatFlux"] - reference["fluxDensity"]) <= tolerance["heatFlux"]["absolute"]
    assert abs(observed["heatRate"] - reference["heatRate"]) <= tolerance["heatRate"]["absolute"]
    assert observed["maxCellCentreAbsoluteError"] <= tolerance["profileTemperature"]["absolute"]
    assert observed["inventoryDeltaJ"] == pytest.approx(0.0, abs=1e-6)
    boundaries = {entry["patch"]: entry for entry in fixture["boundaries"]}
    assert boundaries["hot"]["valueW"] > 0
    assert boundaries["cold"]["valueW"] < 0
    assert boundaries["layerA_to_layerB"]["pairId"] == INTERFACE_PAIR_ID
    assert boundaries["layerB_to_layerA"]["pairId"] == INTERFACE_PAIR_ID
    assert boundaries["layerA_to_layerB"]["valueW"] + boundaries["layerB_to_layerA"][
        "valueW"
    ] == pytest.approx(0.0, abs=1e-6)


def test_property_and_wall_heat_parsers_read_owned_files(tmp_path):
    case = tmp_path / "case"
    (case / "constant/layerA").mkdir(parents=True)
    (case / "constant/layerA/thermophysicalProperties").write_text(
        "transport { kappa 2; }\nthermodynamics { Cp 100; }\nequationOfState { rho 1000; }\n"
    )
    assert _property_constants(case, "layerA") == {"kappa": 2.0, "Cp": 100.0, "rho": 1000.0}
    report = case / "postProcessing/layerA/heatFlux_layerA/0/wallHeatFlux.dat"
    report.parent.mkdir(parents=True)
    report.write_text(
        "# Wall heat-flux\n# Time patch min max integral\n"
        "800 hot 1 1 22.222222224678\n"
        "800 sides 0 0 0\n"
        "800 layerA_to_layerB -1 -1 -22.222222224285\n"
    )
    rows = _heat_rows_at(case, 800)
    assert rows["hot"]["watts"] == pytest.approx(22.222222224678)
    assert rows["sides"]["watts"] == 0
    assert rows["layerA_to_layerB"]["watts"] == pytest.approx(-22.222222224285)
    source_report = case / "postProcessing/nukeHeatSource/0/volFieldValue.dat"
    source_report.parent.mkdir(parents=True)
    source_report.write_text("# Time volIntegrate(qDot)\n800 100\n")
    report_root = case / "postProcessing/nukeHeatSource"
    assert _scalar_at(case, report_root, "volFieldValue.dat", 800) == (
        100.0,
        "postProcessing/nukeHeatSource/0/volFieldValue.dat",
    )
    other = report_root / "400/volFieldValue.dat"
    other.parent.mkdir()
    other.write_text("800 200\n")
    assert _scalar_at(case, report_root, "volFieldValue.dat", 800) is None


def test_measurement_rejects_a_missing_case(tmp_path):
    with pytest.raises(FileNotFoundError):
        measure_thermal_benchmark(tmp_path / "missing", {"timeId": "800"})


def test_generic_patch_roles_require_evidence_for_insulation():
    assert _generic_patch_role("layerA", "hot", None) == ("external", None)
    assert _generic_patch_role("layerA", "sides", None) == ("external", None)
    assert _generic_patch_role("fluid", "fluid_to_solid", None) == ("interface", "fluid-solid")
    roles = {"fluid": {"hotWall": {"role": "external"}}}
    assert _generic_patch_role("fluid", "hotWall", roles) == ("external", None)


@pytest.mark.skipif(
    os.environ.get("NUKE_E2E_OPENFOAM_THERMAL") != "1"
    or shutil.which("chtMultiRegionFoam") is None,
    reason="Requires a real OpenFOAM v2606 with chtMultiRegionFoam.",
)
def test_real_two_layer_case_reaches_the_analytic_steady_state(tmp_path):
    case = tmp_path / "case"
    built = build_thermal_benchmark_case(case)
    assert built["solver"] == "chtMultiRegionFoam"
    assert {region["id"] for region in built["regions"]} == {"layerA", "layerB"}
    from openfoam_custom import _command

    _command(case, "chtMultiRegionFoam")
    measurement = measure_thermal_benchmark(case, {"timeId": "800", "fromTimeId": "400"})
    assert measurement["success"] is True
    reference = measurement["thermalBudget"]["reference"]
    observed = measurement["thermalBenchmark"]
    assert observed["interfaceTemperature"]["value"] == pytest.approx(
        reference["interfaceTemperature"], abs=0.05
    )
    assert observed["heatFlux"]["value"] == pytest.approx(reference["fluxDensity"], abs=0.05)
    assert observed["heatRate"]["value"] == pytest.approx(reference["heatRate"], abs=0.001)
    for profile in observed["profiles"]:
        for value in profile["values"]:
            assert value == pytest.approx(300, abs=100)
    boundaries = measurement["thermalBudget"]["boundaries"]
    pair = [
        entry
        for entry in boundaries
        if entry["role"] == "interface" and entry["pairId"] == INTERFACE_PAIR_ID
    ]
    assert len(pair) == 2
    assert pair[0]["valueW"] + pair[1]["valueW"] == pytest.approx(0.0, abs=1e-6)
    assert measurement["thermalBudget"]["sources"][0]["state"] == "zero"
    assert measurement["thermalBudget"]["inventories"][0]["intervalS"] == pytest.approx(400)
    assert measurement["thermalBudget"]["inventories"][0]["to"]["energyJ"] == pytest.approx(
        measurement["thermalBudget"]["inventories"][0]["from"]["energyJ"], abs=1e-6
    )
    generic = measure_heat_budget(case, {"timeId": "800", "fromTimeId": "400"})
    assert generic["success"] is True
    assert len(generic["thermalBudget"]["boundaries"]) == len(
        measurement["thermalBudget"]["boundaries"]
    )
    assert len(generic["thermalBudget"]["sources"]) == 2
    assert len(generic["thermalBudget"]["inventories"]) == 2
    with pytest.raises(ValueError, match="unique exact written time"):
        measure_thermal_benchmark(case, {"timeId": "800.0"})
    (case / "800/layerB/T").unlink()
    with pytest.raises(ValueError, match="temperature is unavailable"):
        measure_thermal_benchmark(case, {"timeId": "800"})
    assert set(THERMAL_BENCHMARK_SPEC["layers"][0]) == {
        "id",
        "thickness",
        "cells",
        "conductivity",
        "density",
        "heatCapacity",
    }
